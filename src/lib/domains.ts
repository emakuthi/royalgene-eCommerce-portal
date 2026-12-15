// Lightweight client helpers for the tenant-facing custom domain settings tab — mirrors src/lib/billing.ts's pattern.

export interface ApiResult<T = unknown> {
  ok: boolean;
  status: number;
  success?: boolean;
  data?: T;
  error?: string;
}

export interface DomainInstructions {
  cnameTarget: string;
  aRecordTarget: string;
  verification: { type: string; domain: string; value: string }[];
}

// Suffixes under which people buy a name two labels deep (myshop.co.ke). Anything
// else is taken as one label deep (myshop.com).
const TWO_LABEL_SUFFIXES = new Set([
  'co.ke', 'or.ke', 'ac.ke', 'go.ke', 'ne.ke', 'me.ke', 'sc.ke', 'info.ke', 'mobi.ke',
  'co.tz', 'or.tz', 'ac.tz', 'go.tz', 'ne.tz',
  'co.ug', 'or.ug', 'ac.ug', 'go.ug', 'ne.ug',
  'co.rw', 'ac.rw', 'gov.rw',
  'com.ng', 'org.ng', 'co.za', 'org.za', 'com.gh', 'com.et',
  'co.uk', 'org.uk', 'com.au', 'co.in',
]);

/**
 * The name to put in a DNS record for this domain at its registrar: "@" for
 * the domain itself (myshop.co.ke), the part in front of it for a sub-address
 * (shop.myshop.co.ke → "shop").
 */
export function dnsRecordName(domain: string): string {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.');
  const suffixLabels = TWO_LABEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 2 : 1;
  const sub = labels.slice(0, Math.max(0, labels.length - suffixLabels - 1));
  return sub.length ? sub.join('.') : '@';
}

/** The record name for the www. version of a domain: "www" or "www.shop". */
export function wwwRecordName(domain: string): string {
  const name = dnsRecordName(domain);
  return name === '@' ? 'www' : `www.${name}`;
}

export interface DomainState {
  domain: string | null;
  status: 'pending' | 'verified' | 'misconfigured' | null;
  /** The domain reaches the server; while still pending, its certificate is being issued. */
  reachable?: boolean;
  instructions: DomainInstructions | null;
  error?: string;
}

async function request<T>(path: string, token: string | null | undefined, init?: RequestInit): Promise<ApiResult<T>> {
  if (!token) return { ok: false, status: 401, success: false, error: 'Unauthorized' };
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(init?.headers || {}),
      },
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, success: json?.success, data: json?.data as T, error: json?.error };
  } catch (err: unknown) {
    return { ok: false, status: 0, success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function getDomainState(token?: string | null) {
  return request<DomainState>('/api/portal/domain', token);
}

export function setDomain(token: string | null | undefined, domain: string) {
  return request<DomainState>('/api/portal/domain', token, {
    method: 'POST',
    body: JSON.stringify({ domain }),
  });
}

export function removeDomain(token: string | null | undefined) {
  return request<null>('/api/portal/domain', token, { method: 'DELETE' });
}
