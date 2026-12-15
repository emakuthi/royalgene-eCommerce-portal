import React from 'react';
import Link from 'next/link';
import PortalHeader from '@/components/portal/PortalHeader';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SERVER_IP } from '@/lib/domains.server';
import { ROOT_DOMAIN } from '@/lib/tenant';

/**
 * Help: step-by-step guides for owners. For now, connecting their own domain
 * to the online store or the portal; the server side of it is automatic
 * (scripts/vps/custom-domains.sh), so these are only the owner's steps.
 */

function Records({ rows }: { rows: [string, string, string][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="text-sm w-full">
        <thead className="text-gray-500 dark:text-gray-400 text-left">
          <tr>
            <th className="pr-4 py-1 font-normal">Type</th>
            <th className="pr-4 py-1 font-normal">Name</th>
            <th className="py-1 font-normal">Value</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.map(([type, name, value]) => (
            <tr key={type + name}>
              <td className="pr-4 py-1">{type}</td>
              <td className="pr-4 py-1">{name}</td>
              <td className="py-1 break-all">{value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Steps({ children }: { children: React.ReactNode }) {
  return <ol className="list-decimal pl-5 space-y-3 text-sm text-gray-700 dark:text-gray-300">{children}</ol>;
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-amber-700 dark:text-amber-400">{children}</p>;
}

export default function HelpPage() {
  const cnameTarget = ROOT_DOMAIN.split(':')[0];
  return (
    <div>
      <PortalHeader
        backHref="/dashboard"
        title="Help"
        description="Step-by-step guides for setting up RoyalTrack."
        breadcrumbs={[{ label: 'Portal', href: '/portal' }, { label: 'Help' }]}
      />

      <div className="px-4 sm:px-6 py-4 space-y-6 max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Using your own domain</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-gray-700 dark:text-gray-300">
            <p>You can open your online store, or your RoyalTrack portal, on a domain you own, like myshop.co.ke.</p>
            <p>
              You only add one or two DNS records where you bought the domain (Truehost, HostPinnacle, Safaricom, GoDaddy
              and others: look for <em>DNS Management</em> or <em>DNS Zone</em>). We set up everything else for you,
              including the security certificate (the padlock 🔒).
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li><a href="#store-domain" className="text-[hsl(var(--primary))] hover:underline">Put your online store on your domain</a></li>
              <li><a href="#store-subdomain" className="text-[hsl(var(--primary))] hover:underline">Keep your current website and add your shop</a></li>
              <li><a href="#portal-domain" className="text-[hsl(var(--primary))] hover:underline">Open your portal on your domain</a></li>
              <li><a href="#domain-problems" className="text-[hsl(var(--primary))] hover:underline">If it doesn&apos;t connect</a></li>
            </ul>
          </CardContent>
        </Card>

        <Card id="store-domain" className="scroll-mt-24">
          <CardHeader>
            <CardTitle className="text-base">Put your online store on your domain</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Your whole domain (e.g. myshop.co.ke) becomes your RoyalTrack shop. If the domain already has a website,
              that website is replaced. To keep it, see{' '}
              <a href="#store-subdomain" className="text-[hsl(var(--primary))] hover:underline">the next guide</a>.
            </p>
            <Steps>
              <li>
                Open <Link href="/online-store" className="text-[hsl(var(--primary))] hover:underline">Online store</Link>.
                In <em>Your own domain</em>, type your domain without www or https (e.g. myshop.co.ke) and save.
              </li>
              <li>
                Where you bought the domain, add these two records. If there is already a record with the same name, edit
                it instead of adding another.
                <div className="mt-2">
                  <Records rows={[['A', '@', SERVER_IP], ['CNAME', 'www', 'myshop.co.ke (your domain)']]} />
                </div>
              </li>
              <li>
                Wait a few minutes, up to a few hours. When it&apos;s ready, the Online store page shows
                <em> connected</em> and your shop opens at https://www.myshop.co.ke.
              </li>
            </Steps>
            <Note>Don&apos;t change the MX records, so your email keeps working.</Note>
          </CardContent>
        </Card>

        <Card id="store-subdomain" className="scroll-mt-24">
          <CardHeader>
            <CardTitle className="text-base">Keep your current website and add your shop</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Your current website stays as it is, and your RoyalTrack shop opens on a sub-address such as
              shop.myshop.co.ke. Add a &quot;Shop online&quot; button on your website that links to it.
            </p>
            <Steps>
              <li>
                Open <Link href="/online-store" className="text-[hsl(var(--primary))] hover:underline">Online store</Link>.
                In <em>Your own domain</em>, type the sub-address (e.g. shop.myshop.co.ke) and save.
              </li>
              <li>
                Where you bought the domain, add these two records:
                <div className="mt-2">
                  <Records rows={[['A', 'shop', SERVER_IP], ['CNAME', 'www.shop', 'shop.myshop.co.ke']]} />
                </div>
                <p className="mt-2">The Online store page shows the exact names for the sub-address you chose.</p>
              </li>
              <li>Wait a few minutes, up to a few hours. Your shop then opens at https://shop.myshop.co.ke.</li>
            </Steps>
            <Note>
              Don&apos;t change the existing @, www or MX records, so your current website and email keep working.
            </Note>
          </CardContent>
        </Card>

        <Card id="portal-domain" className="scroll-mt-24">
          <CardHeader>
            <CardTitle className="text-base">Open your portal on your domain</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-300">
              Optional: you and your staff sign in to RoyalTrack on your own address, e.g. stock.myshop.co.ke. Only the
              owner or an admin can set this up.
            </p>
            <Steps>
              <li>
                Open <Link href="/settings?tab=domain" className="text-[hsl(var(--primary))] hover:underline">Settings → Domain</Link>,
                type the address and tap <em>Add Domain</em>.
              </li>
              <li>
                Where you bought the domain, add the record shown there:
                <div className="mt-2">
                  <Records rows={[['CNAME', 'stock', cnameTarget], ['A', '@', `${SERVER_IP} (only if you use the domain itself)`]]} />
                </div>
              </li>
              <li>Wait until Settings → Domain shows <em>Verified — this domain is live</em>.</li>
            </Steps>
            <Note>Use a different address from your online store, so the two don&apos;t clash.</Note>
          </CardContent>
        </Card>

        <Card id="domain-problems" className="scroll-mt-24">
          <CardHeader>
            <CardTitle className="text-base">If it doesn&apos;t connect</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc pl-5 space-y-3 text-sm text-gray-700 dark:text-gray-300">
              <li>
                <strong>Your domain uses Cloudflare:</strong> set the records to <em>DNS only</em> (grey cloud), not
                <em> Proxied</em> (orange cloud), and ignore Cloudflare&apos;s suggestion to turn the proxy on.
              </li>
              <li>
                <strong>It still points somewhere else:</strong> an old A record for the same name is still there. Edit
                it to {SERVER_IP} rather than adding a second one.
              </li>
              <li>
                <strong>You just changed nameservers:</strong> the old address can take a few hours to clear. Check
                again later.
              </li>
              <li>
                <strong>Still stuck after a few hours?</strong> Send us a screenshot of your domain&apos;s DNS page and
                we&apos;ll sort it out.
              </li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
