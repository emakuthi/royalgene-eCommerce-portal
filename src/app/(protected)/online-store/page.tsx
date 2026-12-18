"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Globe, ExternalLink, Upload } from "lucide-react";
import PortalHeader from "@/components/portal/PortalHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useHydratedAuth } from "@/lib/hooks";
import { uploadProductImage } from "@/lib/image-utils";
import { STORE_TYPES, type StoreProfile } from "@/lib/online-store-profile";
import StoreAddonPanel, { type StoreAddonInfo } from "./store-addon-panel";

interface OnlineStore {
  allowed: boolean;
  paid: boolean;
  addon: StoreAddonInfo;
  enabled: boolean;
  storeAddress: string;
  domain: string | null;
  domainSetup: { aName: string; aRecord: string; wwwName: string; wwwCname: string; connected: boolean; pointsTo: string[]; proxied: boolean } | null;
  profile: StoreProfile;
  profileProblems: string[];
  whatsappNumber: string;
  onlineOrdersShopId: string | null;
  payments: Payments;
}

interface Payments {
  mpesaEnabled: boolean;
  mpesa: {
    instructions: string;
    businessName: string;
    businessPhone: string;
    paybillNumber: string;
    accountNumber: string;
    additionalInfo: string;
  };
  bankEnabled: boolean;
  bank: {
    instructions: string;
    bankName: string;
    accountNumber: string;
    accountHolder: string;
    bankCode: string;
    swiftCode: string;
    additionalInfo: string;
  };
  promptsAvailable: boolean;
}

type Section = keyof StoreProfile;

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-sm">{label}</Label>
      {children}
      {hint && (
        <p className="text-xs text-gray-500 dark:text-gray-400">{hint}</p>
      )}
    </div>
  );
}

export default function OnlineStorePage() {
  const { token } = useHydratedAuth();
  const [store, setStore] = useState<OnlineStore | null>(null);
  const [profile, setProfile] = useState<StoreProfile | null>(null);
  const [domain, setDomain] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [payments, setPayments] = useState<Payments | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"save" | "switch" | "logo" | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const logoInput = useRef<HTMLInputElement | null>(null);

  const headers = useCallback(
    () => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    }),
    [token],
  );

  const apply = (data: OnlineStore) => {
    setStore(data);
    setProfile(data.profile);
    setDomain(data.domain ?? "");
    setWhatsapp(data.whatsappNumber);
    setPayments(data.payments);
  };

  const load = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const json = await fetch("/api/portal/online-store", {
        headers: headers(),
        cache: "no-store",
      }).then((r) => r.json());
      if (!json?.success)
        throw new Error(json?.error || "Could not load your online store");
      apply(json.data);
    } catch (e) {
      toast.error(
        e instanceof Error ? e.message : "Could not load your online store",
      );
    } finally {
      setLoading(false);
    }
  }, [token, headers]);

  useEffect(() => {
    void load();
  }, [load]);

  // Back from Paystack (paying for the online store): record the payment
  // straight away, in case its webhook hasn't arrived yet.
  useEffect(() => {
    if (!token) return;
    const params = new URLSearchParams(window.location.search);
    const reference = params.get("reference") || params.get("trxref");
    if (!reference) return;
    window.history.replaceState(null, "", window.location.pathname);
    if (params.get("checkout") === "cancelled") {
      toast.info("Payment cancelled");
      return;
    }
    void fetch(
      `/api/portal/online-store/addon?reference=${encodeURIComponent(reference)}`,
      { headers: headers(), cache: "no-store" },
    )
      .then((r) => r.json())
      .then((json) => {
        if (json?.success && json.data?.status === "success") {
          apply(json.data.store);
          toast.success("Payment received. Your online store is paid for.");
        } else if (json?.success) {
          toast.error(json.data?.gatewayResponse || "The payment was not completed");
        } else {
          toast.error(json?.error || "Could not check the payment");
        }
      })
      .catch(() => toast.error("Could not check the payment"));
  }, [token, headers]);

  const put = async (
    body: Record<string, unknown>,
    kind: "save" | "switch",
    done: string,
  ) => {
    setBusy(kind);
    setProblems([]);
    try {
      const json = await fetch("/api/portal/online-store", {
        method: "PUT",
        headers: headers(),
        body: JSON.stringify(body),
      }).then((r) => r.json());
      if (!json?.success) {
        setProblems(json?.problems ?? []);
        throw new Error(json?.error || "Could not save");
      }
      apply(json.data);
      toast.success(done);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };

  const set = <S extends Section>(
    section: S,
    field: keyof StoreProfile[S],
    value: string | number,
  ) =>
    setProfile((p) =>
      p ? { ...p, [section]: { ...p[section], [field]: value } } : p,
    );

  const uploadLogo = async (file: File) => {
    setBusy("logo");
    try {
      const url = await uploadProductImage(
        file,
        "store-logo",
        token ?? undefined,
      );
      set("brand", "logoUrl", url);
      toast.success("Logo uploaded. Save to use it on your website.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setBusy(null);
    }
  };

  if (loading || !store || !profile) {
    return (
      <div>
        <PortalHeader
          backHref="/dashboard"
          title="Online store"
          description="Your website: switch it on, and set the brand and details shoppers see."
          breadcrumbs={[
            { label: "Portal", href: "/portal" },
            { label: "Online store" },
          ]}
        />
        <p className="px-4 sm:px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
          {loading ? "Loading…" : "Your online store could not be loaded."}
        </p>
      </div>
    );
  }

  const live = store.enabled;
  const siteUrl = store.domain
    ? `https://www.${store.domain}`
    : store.storeAddress;

  return (
    <div>
      <PortalHeader
        backHref="/dashboard"
        title="Online store"
        description="Your website: switch it on, and set the brand and details shoppers see."
        breadcrumbs={[
          { label: "Portal", href: "/portal" },
          { label: "Online store" },
        ]}
      />

      <div className="px-4 sm:px-6 py-4 space-y-6 max-w-3xl">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Globe className="h-5 w-5" /> Your website
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <StoreAddonPanel
              addon={store.addon}
              token={token}
              onStore={(data) => apply(data as OnlineStore)}
            />
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${live ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300" : "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400"}`}
              >
                {live ? "Live" : "Off"}
              </span>
              {live && (
                <a
                  href={siteUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-sm text-[hsl(var(--primary))] hover:underline"
                >
                  {siteUrl.replace(/^https:\/\//, "")}{" "}
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <div className="ml-auto">
                <Button
                  size="sm"
                  variant={live ? "outline" : "default"}
                  disabled={busy !== null || (!live && !store.allowed)}
                  onClick={() =>
                    put(
                      { enabled: !live },
                      "switch",
                      live ? "Your website is now off" : "Your website is live",
                    )
                  }
                >
                  {live ? "Switch off" : "Go live"}
                </Button>
              </div>
            </div>
            {!live && store.profileProblems.length > 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Before going live: {store.profileProblems.join(" ")}
              </p>
            )}
            <Field
              label="Store address"
              hint="Always works once your store is live."
            >
              <Input
                value={store.storeAddress.replace(/^https:\/\//, "")}
                readOnly
                className="bg-gray-50 dark:bg-gray-900"
              />
            </Field>
            <Field
              label="Your own domain (optional)"
              hint={
                store.paid || store.domain
                  ? "e.g. myshop.co.ke, or shop.myshop.co.ke to keep your current website. Save, then add the DNS records shown below where you bought the domain."
                  : "Available once you've paid for the online store."
              }
            >
              <Input
                value={domain}
                placeholder="myshop.co.ke"
                disabled={!store.paid && !store.domain}
                onChange={(e) => setDomain(e.target.value)}
              />
            </Field>
            {store.domainSetup && (
              <div className="rounded-md border border-gray-200 dark:border-gray-800 p-3 text-sm space-y-2">
                <p className="font-medium">
                  {store.domain}:{" "}
                  {store.domainSetup.connected ? (
                    <span className="text-emerald-600">
                      connected. The secure (https) version is ready within a
                      few minutes.
                    </span>
                  ) : (
                    <span className="text-amber-600">waiting for DNS</span>
                  )}
                </p>
                {!store.domainSetup.connected && store.domainSetup.proxied && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    Your domain is on Cloudflare with the proxy on (orange
                    cloud). Edit both records and switch them to &quot;DNS
                    only&quot; (grey cloud), or the website can&apos;t get its
                    secure certificate.
                  </p>
                )}
                {!store.domainSetup.connected &&
                  !store.domainSetup.proxied &&
                  store.domainSetup.pointsTo.length > 0 && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      Your domain still points to{" "}
                      {store.domainSetup.pointsTo.join(", ")}. Change the A
                      record to {store.domainSetup.aRecord}. If you just moved
                      the domain to new nameservers, the old address can take
                      a few hours to clear.
                    </p>
                  )}
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Where you bought the domain, add these records (changes can
                  take up to a few hours to spread):
                </p>
                <table className="text-xs w-full">
                  <thead className="text-gray-500 dark:text-gray-400 text-left">
                    <tr>
                      <th className="pr-3 font-normal">Type</th>
                      <th className="pr-3 font-normal">Name</th>
                      <th className="font-normal">Value</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    <tr>
                      <td className="pr-3">A</td>
                      <td className="pr-3">{store.domainSetup.aName}</td>
                      <td>{store.domainSetup.aRecord}</td>
                    </tr>
                    <tr>
                      <td className="pr-3">CNAME</td>
                      <td className="pr-3">{store.domainSetup.wwwName}</td>
                      <td>{store.domainSetup.wwwCname}</td>
                    </tr>
                  </tbody>
                </table>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  If the domain uses Cloudflare, set both records to &quot;DNS
                  only&quot; (grey cloud) and ignore Cloudflare&apos;s suggestion
                  to turn the proxy on. Don&apos;t change MX records, so your
                  email keeps working.
                  {store.domainSetup.aName !== "@" &&
                    " Your main website's @ and www records stay as they are."}
                </p>
                <Link
                  href="/help#store-domain"
                  className="text-xs text-[hsl(var(--primary))] hover:underline"
                >
                  Step-by-step guide
                </Link>
              </div>
            )}
            {store.onlineOrdersShopId === null && (
              <p className="text-sm text-gray-600 dark:text-gray-300">
                Choose which shop&apos;s stock your website sells on{" "}
                <Link
                  href="/online-orders"
                  className="text-[hsl(var(--primary))] hover:underline"
                >
                  Online orders
                </Link>
                .
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Brand</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2 flex items-center gap-4">
              <div className="h-16 w-16 rounded-lg border border-gray-200 dark:border-gray-800 flex items-center justify-center overflow-hidden bg-white">
                {profile.brand.logoUrl ? (
                  <img
                    src={profile.brand.logoUrl}
                    alt=""
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <span
                    className="text-2xl font-semibold"
                    style={{ color: profile.brand.primaryColor }}
                  >
                    {profile.brand.wordmark.charAt(0).toUpperCase()}
                  </span>
                )}
              </div>
              <input
                ref={logoInput}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadLogo(f);
                  e.target.value = "";
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => logoInput.current?.click()}
              >
                <Upload className="h-4 w-4 mr-1" />{" "}
                {busy === "logo" ? "Uploading…" : "Upload logo"}
              </Button>
            </div>
            <Field label="Logo text">
              <Input
                value={profile.brand.wordmark}
                maxLength={30}
                onChange={(e) => set("brand", "wordmark", e.target.value)}
              />
            </Field>
            <Field label="Line under the logo">
              <Input
                value={profile.brand.tagline}
                maxLength={30}
                onChange={(e) => set("brand", "tagline", e.target.value)}
              />
            </Field>
            <Field label="Brand colour">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={profile.brand.primaryColor}
                  onChange={(e) =>
                    set("brand", "primaryColor", e.target.value.toUpperCase())
                  }
                  className="h-9 w-12 rounded border border-gray-300 dark:border-gray-700"
                />
                <Input
                  value={profile.brand.primaryColor}
                  maxLength={7}
                  onChange={(e) => set("brand", "primaryColor", e.target.value)}
                />
              </div>
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Business details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Business name">
              <Input
                value={profile.business.name}
                maxLength={80}
                onChange={(e) => set("business", "name", e.target.value)}
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={profile.business.email}
                onChange={(e) => set("business", "email", e.target.value)}
              />
            </Field>
            <Field label="Phone">
              <Input
                value={profile.business.phone}
                placeholder="+254 7XX XXX XXX"
                onChange={(e) => set("business", "phone", e.target.value)}
              />
            </Field>
            <Field
              label="WhatsApp for orders"
              hint="Shoppers can ask about a product here. Leave empty to hide the button."
            >
              <Input
                value={whatsapp}
                placeholder="+254 7XX XXX XXX"
                onChange={(e) => setWhatsapp(e.target.value)}
              />
            </Field>
            <Field label="Town / area">
              <Input
                value={profile.business.location}
                maxLength={80}
                placeholder="Nairobi, Kenya"
                onChange={(e) => set("business", "location", e.target.value)}
              />
            </Field>
            <Field label="Street address (optional)">
              <Input
                value={profile.business.address}
                maxLength={160}
                onChange={(e) => set("business", "address", e.target.value)}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Opening hours (optional)">
                <textarea
                  rows={2}
                  value={profile.business.hours}
                  maxLength={160}
                  onChange={(e) => set("business", "hours", e.target.value)}
                  className="w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-3 py-2 text-sm"
                />
              </Field>
            </div>
            <Field
              label="Delivery from (KES)"
              hint="Your lowest delivery fee; 0 means free delivery."
            >
              <Input
                type="number"
                min={0}
                value={profile.delivery.fromKES}
                onChange={(e) =>
                  set(
                    "delivery",
                    "fromKES",
                    e.target.value === "" ? 0 : Number(e.target.value),
                  )
                }
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Search &amp; content</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Field
                label="About your store"
                hint="One or two sentences on what you sell. Shown on Google, your home page and the footer."
              >
                <textarea
                  rows={2}
                  value={profile.content.description}
                  maxLength={300}
                  placeholder="e.g. Fresh fruit and vegetables from Kisumu farms, delivered the same day."
                  onChange={(e) =>
                    set("content", "description", e.target.value)
                  }
                  className="w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-3 py-2 text-sm"
                />
              </Field>
            </div>
            <Field
              label="Google title (optional)"
              hint={`Shown after your name: "${profile.business.name || "Your store"} - ${profile.content.title || "Shop online in Kenya"}"`}
            >
              <Input
                value={profile.content.title}
                maxLength={70}
                placeholder="e.g. Fresh Groceries in Kisumu"
                onChange={(e) => set("content", "title", e.target.value)}
              />
            </Field>
            <Field
              label="Kind of shop"
              hint="Helps Google show your store for the right searches."
            >
              <select
                value={profile.content.storeType}
                onChange={(e) => set("content", "storeType", e.target.value)}
                className="h-9 w-full rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 px-3 text-sm"
              >
                {STORE_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Returns window (days)"
              hint="Days after delivery a customer may return an item. 0 means you only take back faulty or wrong items. Your return policy page follows this."
            >
              <Input
                type="number"
                min={0}
                max={90}
                value={profile.content.returnDays}
                onChange={(e) =>
                  set(
                    "content",
                    "returnDays",
                    e.target.value === ""
                      ? 0
                      : Math.round(Number(e.target.value)),
                  )
                }
              />
            </Field>
            <div className="hidden sm:block" />
            <Field
              label="Google Ads conversion (optional)"
              hint="Counts each order in your Google Ads account, e.g. AW-123456789/AbCdEf."
            >
              <Input
                value={profile.marketing.googleAdsConversion}
                maxLength={60}
                placeholder="AW-…/…"
                onChange={(e) =>
                  set("marketing", "googleAdsConversion", e.target.value.trim())
                }
              />
            </Field>
            <Field
              label="Google Ads add to cart (optional)"
              hint="Counts items added to the bag. Same AW-… account as above."
            >
              <Input
                value={profile.marketing.googleAdsAddToCart}
                maxLength={60}
                placeholder="AW-…/…"
                onChange={(e) =>
                  set("marketing", "googleAdsAddToCart", e.target.value.trim())
                }
              />
            </Field>
            <Field
              label="Google Ads begin checkout (optional)"
              hint="Counts shoppers reaching checkout. Same AW-… account as above."
            >
              <Input
                value={profile.marketing.googleAdsBeginCheckout}
                maxLength={60}
                placeholder="AW-…/…"
                onChange={(e) =>
                  set("marketing", "googleAdsBeginCheckout", e.target.value.trim())
                }
              />
            </Field>
            <Field
              label="Google tag ID (optional)"
              hint="Loads your own Google tag on every page, e.g. Analytics G-ABC123XYZ."
            >
              <Input
                value={profile.marketing.googleTagId}
                maxLength={30}
                placeholder="G-…"
                onChange={(e) =>
                  set("marketing", "googleTagId", e.target.value.trim())
                }
              />
            </Field>
            <Field
              label="Google Search Console code (optional)"
              hint="From Search Console's HTML tag method. Pasting the whole tag works too."
            >
              <Input
                value={profile.marketing.googleVerification}
                maxLength={300}
                onChange={(e) =>
                  set("marketing", "googleVerification", e.target.value.trim())
                }
              />
            </Field>
          </CardContent>
        </Card>

        {payments && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Payments</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={payments.mpesaEnabled}
                    onChange={(e) =>
                      setPayments({
                        ...payments,
                        mpesaEnabled: e.target.checked,
                      })
                    }
                    className="rounded border-[hsl(var(--border))]"
                  />
                  Take M-Pesa
                </label>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {payments.promptsAvailable ? (
                    "Shoppers get a payment prompt on their phone, paid straight to your Paybill/Till. Paid orders become sales automatically."
                  ) : (
                    <>
                      Shoppers see the Paybill/Till below and pay themselves. To
                      send them a payment prompt instead, add your M-Pesa
                      (Daraja) keys in{" "}
                      <Link
                        href="/settings"
                        className="text-[hsl(var(--primary))] hover:underline"
                      >
                        Settings → Integrations
                      </Link>
                      .
                    </>
                  )}
                </p>
                {payments.mpesaEnabled && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      [
                        ["paybillNumber", "Paybill or Till number"],
                        ["accountNumber", "Account number (Paybill only)"],
                        ["businessName", "Name shoppers will see"],
                        [
                          "businessPhone",
                          "M-Pesa phone (Send Money, optional)",
                        ],
                      ] as const
                    ).map(([k, label]) => (
                      <Field key={k} label={label}>
                        <Input
                          value={payments.mpesa[k]}
                          onChange={(e) =>
                            setPayments({
                              ...payments,
                              mpesa: { ...payments.mpesa, [k]: e.target.value },
                            })
                          }
                        />
                      </Field>
                    ))}
                    <div className="sm:col-span-2">
                      <Field label="Instructions for shoppers (optional)">
                        <Input
                          value={payments.mpesa.instructions}
                          placeholder="e.g. Use your order number as the account"
                          onChange={(e) =>
                            setPayments({
                              ...payments,
                              mpesa: {
                                ...payments.mpesa,
                                instructions: e.target.value,
                              },
                            })
                          }
                        />
                      </Field>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={payments.bankEnabled}
                    onChange={(e) =>
                      setPayments({
                        ...payments,
                        bankEnabled: e.target.checked,
                      })
                    }
                    className="rounded border-[hsl(var(--border))]"
                  />
                  Take bank transfers
                </label>
                {payments.bankEnabled && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      [
                        ["bankName", "Bank"],
                        ["accountNumber", "Account number"],
                        ["accountHolder", "Account name"],
                        ["bankCode", "Branch / bank code (optional)"],
                      ] as const
                    ).map(([k, label]) => (
                      <Field key={k} label={label}>
                        <Input
                          value={payments.bank[k]}
                          onChange={(e) =>
                            setPayments({
                              ...payments,
                              bank: { ...payments.bank, [k]: e.target.value },
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                )}
              </div>

              {!payments.mpesaEnabled && !payments.bankEnabled && (
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  With no payment method on, shoppers send their order to you by
                  WhatsApp or email and pay as you agree.
                </p>
              )}
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Social links (optional)</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            {(["instagram", "facebook", "tiktok"] as const).map((k) => (
              <Field
                key={k}
                label={
                  k === "tiktok"
                    ? "TikTok"
                    : k.charAt(0).toUpperCase() + k.slice(1)
                }
              >
                <Input
                  value={profile.social[k]}
                  placeholder="https://…"
                  onChange={(e) => set("social", k, e.target.value)}
                />
              </Field>
            ))}
          </CardContent>
        </Card>

        {problems.length > 1 && (
          <ul className="list-disc pl-5 text-sm text-red-600 space-y-0.5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}

        <div className="flex justify-end gap-2 pb-8">
          <Button
            variant="outline"
            disabled={busy !== null}
            onClick={() => store && apply(store)}
          >
            Discard changes
          </Button>
          <Button
            disabled={busy !== null}
            onClick={() =>
              put(
                {
                  profile,
                  domain: domain.trim() || null,
                  whatsappNumber: whatsapp,
                  payments,
                },
                "save",
                "Saved. Your website shows it within 5 minutes.",
              )
            }
          >
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
        </div>
      </div>
    </div>
  );
}
