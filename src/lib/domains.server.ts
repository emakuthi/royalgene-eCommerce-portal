import 'server-only';
import { promises as dns } from 'node:dns';
import { isIPv4 } from 'node:net';
import { supabaseAdmin } from './supabase-client';
import { ROOT_DOMAIN } from './tenant';
import type { DomainInstructions, DomainState } from './domains';

export type { DomainInstructions, DomainState } from './domains';

// Custom domains are served by the VPS's own nginx. The portal only records a
// workspace's domain and checks that it reaches the server. The VPS runs
// scripts/vps/custom-domains.sh every few minutes: once the domain reaches the
// server it issues the certificate, adds the nginx site and marks the domain
// 'verified', which is when the middleware starts routing it to the workspace.
// The script also removes the site of a domain no workspace uses any more.

/** The VPS's public address, for customers' A records. */
export const SERVER_IP = process.env.CUSTOM_DOMAIN_SERVER_IP || '195.110.58.34';
/** The VPS nginx answers this on port 80 for any host (see the script). */
const CHECK_PATH = '/.well-known/acme-challenge/royaltrack-domain-check';
const CHECK_BODY = 'royaltrack-ok';

/** Domain labels: lowercase, dot-separated, standard hostname characters. Allows apex or subdomain. */
const DOMAIN_PATTERN = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export function isValidDomain(domain: string): boolean {
  return DOMAIN_PATTERN.test(domain.toLowerCase());
}

const rootHost = (): string => ROOT_DOMAIN.split(':')[0];

function instructions(): DomainInstructions {
  return { cnameTarget: rootHost(), aRecordTarget: SERVER_IP, verification: [] };
}

// Public resolvers: the VPS's own one can keep a domain's old address, or "no
// such name", for up to a day after its nameservers move.
const publicDns = new dns.Resolver({ timeout: 4000, tries: 2 });
publicDns.setServers(['1.1.1.1', '8.8.8.8']);

/** Cloudflare's proxy ranges (www.cloudflare.com/ips-v4): an A record here means the orange cloud is on. */
const CLOUDFLARE_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];

function ipToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

export function isCloudflareIp(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const n = ipToInt(ip);
  return CLOUDFLARE_V4.some((cidr) => {
    const [base, bits] = cidr.split('/');
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (n & mask) === (ipToInt(base) & mask);
  });
}

/** Where public DNS sends a domain now; empty when it has no A record (or the lookup failed). */
export async function publicAddresses(domain: string): Promise<string[]> {
  try {
    return await publicDns.resolve4(domain);
  } catch {
    return [];
  }
}

export interface DomainCheck {
  /** Our server answers on the domain. */
  reaches: boolean;
  /** Its A records on public DNS. */
  addresses: string[];
  /** The records go through Cloudflare's proxy, which must be off ("DNS only") for our certificate. */
  proxied: boolean;
}

/**
 * Whether the domain reaches this server: its public DNS points straight at
 * the VPS, or nginx's check file answers over plain HTTP (in case the server
 * can't look the name up the way visitors do).
 */
export async function checkDomain(domain: string): Promise<DomainCheck> {
  const addresses = await publicAddresses(domain);
  const proxied = addresses.length > 0 && addresses.every(isCloudflareIp);
  if (addresses.includes(SERVER_IP)) return { reaches: true, addresses, proxied: false };
  try {
    const res = await fetch(`http://${domain}${CHECK_PATH}`, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (res.ok && (await res.text()).trim() === CHECK_BODY && !proxied) return { reaches: true, addresses, proxied };
  } catch {
    // not reachable over HTTP either
  }
  return { reaches: false, addresses, proxied };
}

export async function domainReachesServer(domain: string): Promise<boolean> {
  return (await checkDomain(domain)).reaches;
}

/** Attaches a new custom domain to an organization. Always starts 'pending' — see resolveOrganizationByCustomDomainEdge for why. */
export async function setCustomDomain(organizationId: string, domain: string): Promise<DomainState> {
  const normalized = domain.trim().toLowerCase().replace(/\.$/, '');
  if (!isValidDomain(normalized)) {
    return { domain: null, status: null, instructions: null, error: 'That doesn\'t look like a valid domain' };
  }
  const root = rootHost();
  if (normalized === root || normalized.endsWith(`.${root}`)) {
    return { domain: null, status: null, instructions: null, error: 'That is already a RoyalTrack address. Enter a domain you own.' };
  }

  const { data: taken } = await supabaseAdmin
    .from('Organization')
    .select('id')
    .eq('customDomain', normalized)
    .neq('id', organizationId)
    .limit(1)
    .maybeSingle();
  if (taken) {
    return { domain: null, status: null, instructions: null, error: 'That domain is already used by another workspace.' };
  }

  const { error } = await supabaseAdmin
    .from('Organization')
    .update({ customDomain: normalized, customDomainStatus: 'pending', updatedAt: new Date().toISOString() })
    .eq('id', organizationId);
  if (error) {
    return { domain: null, status: null, instructions: null, error: error.message };
  }

  return refreshCustomDomainStatus(organizationId);
}

/**
 * Re-checks whether the domain reaches the server. Only the VPS script marks a
 * domain 'verified' (its certificate and site are live by then), and a
 * verified domain is never downgraded here: a failed check from inside the
 * server is weaker evidence than the live site.
 */
export async function refreshCustomDomainStatus(organizationId: string): Promise<DomainState> {
  const { data: org } = await supabaseAdmin
    .from('Organization')
    .select('customDomain, customDomainStatus')
    .eq('id', organizationId)
    .maybeSingle();

  if (!org?.customDomain) {
    return { domain: null, status: null, instructions: null };
  }

  const reachable = await domainReachesServer(org.customDomain);
  const status: DomainState['status'] = org.customDomainStatus === 'verified' ? 'verified' : reachable ? 'pending' : 'misconfigured';
  if (status !== org.customDomainStatus) {
    await supabaseAdmin
      .from('Organization')
      .update({ customDomainStatus: status, updatedAt: new Date().toISOString() })
      .eq('id', organizationId);
  }

  return { domain: org.customDomain, status, reachable, instructions: instructions() };
}

/** Frees the domain; the VPS script removes its site and certificate on its next run. */
export async function removeCustomDomain(organizationId: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabaseAdmin
    .from('Organization')
    .update({ customDomain: null, customDomainStatus: null, updatedAt: new Date().toISOString() })
    .eq('id', organizationId);
  if (error) return { ok: false, error: error.message };

  return { ok: true };
}
