"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import MpesaPayDialog from "@/components/billing/mpesa-pay-dialog";

export interface StoreAddonInfo {
  access: "exempt" | "switched_off" | "restricted" | "included" | "addon" | "none";
  onSale: boolean;
  trialAvailable: boolean;
  trialDays: number;
  trialing: boolean;
  trialEnd: string | null;
  paidThrough: string | null;
  interval: "monthly" | "annually" | null;
  renewsByCard: boolean;
  /** M-Pesa is a prompt from RoyalTrack's Paybill rather than Paystack's page. */
  mpesaPrompt?: boolean;
  /** ...and can also be paid from the owner's own M-Pesa menu with an account no. */
  mpesaPaybill?: boolean;
  monthlyPrice: number;
  annualPrice: number;
  currency: string;
}

const date = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleDateString("en-KE", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "";

/**
 * How the website is paid for: the online store add-on's free trial, card or
 * M-Pesa payment and cancelling, or why nothing needs paying.
 */
export default function StoreAddonPanel({
  addon,
  token,
  onStore,
}: {
  addon: StoreAddonInfo;
  token: string | null;
  /** Called with the online store after a trial starts or the add-on is cancelled. */
  onStore: (store: unknown) => void;
}) {
  const [period, setPeriod] = useState<"monthly" | "annually">(
    addon.interval ?? "monthly",
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [mpesaOpen, setMpesaOpen] = useState(false);

  // Once the prompt is paid the add-on has been extended; show the store as it now is.
  const refreshStore = useCallback(async () => {
    toast.success("Your online store is paid.");
    const json = await fetch("/api/portal/online-store", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => r.json())
      .catch(() => null);
    if (json?.success) onStore(json.data);
  }, [token, onStore]);

  const post = async (body: Record<string, unknown>, kind: string) => {
    setBusy(kind);
    try {
      const json = await fetch("/api/portal/online-store/addon", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      }).then((r) => r.json());
      if (!json?.success) throw new Error(json?.error || "Something went wrong");
      if (body.action === "checkout") {
        window.location.href = json.data.checkoutUrl;
        return;
      }
      onStore(json.data);
      toast.success(json.message || "Done");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  const note = (text: React.ReactNode, ok = true) => (
    <p
      className={`flex items-start gap-2 rounded-md p-3 text-sm ${ok ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200" : "bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"}`}
    >
      {ok ? (
        <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
      ) : (
        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
      )}
      <span>{text}</span>
    </p>
  );

  if (addon.access === "exempt") return note("Your online store is free for your workspace.");
  if (addon.access === "included") return note("Your plan includes the online store.");
  if (addon.access === "switched_off") {
    return note("Your online store has been switched off by RoyalTrack. Contact us to turn it back on.", false);
  }
  if (addon.access === "restricted") {
    return note(
      <>
        Your plan has run out, so your website can&apos;t run. Renew it in{" "}
        <Link href="/settings?tab=billing" className="underline">
          Settings → Billing
        </Link>
        .
      </>,
      false,
    );
  }
  if (!addon.onSale) {
    return note("Your plan doesn't include an online store yet. You can fill in your details now.", false);
  }

  const price = (n: number) => `${addon.currency} ${n.toLocaleString("en-KE")}`;
  const paid = addon.access === "addon" && !addon.trialing;
  const status =
    addon.access === "addon"
      ? addon.trialing
        ? `Free trial until ${date(addon.trialEnd)}.`
        : addon.renewsByCard
          ? `Paid until ${date(addon.paidThrough)}. Your card renews it automatically.`
          : `Paid until ${date(addon.paidThrough)}. Pay again before then to keep your website open.`
      : addon.trialAvailable
        ? `Add an online store for ${price(addon.monthlyPrice)} a month. Try it free for ${addon.trialDays} days first.`
        : "Your online store's trial or paid period has ended. Pay to switch your website back on.";

  return (
    <div className="rounded-md border border-gray-200 dark:border-gray-800 p-3 space-y-3">
      <p className="text-sm">
        <span className="font-medium">Online store add-on.</span> {status}
      </p>
      {addon.trialAvailable && (
        <Button size="sm" disabled={busy !== null} onClick={() => post({ action: "trial" }, "trial")}>
          {busy === "trial" ? "Starting…" : `Start ${addon.trialDays}-day free trial`}
        </Button>
      )}
      {!addon.renewsByCard && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-gray-200 dark:border-gray-800 p-0.5">
            {(["monthly", "annually"] as const).map((i) => (
              <button
                key={i}
                type="button"
                onClick={() => setPeriod(i)}
                className={`rounded px-2.5 py-1 text-xs ${period === i ? "bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900" : "text-gray-600 dark:text-gray-300"}`}
              >
                {i === "monthly" ? `${price(addon.monthlyPrice)} / month` : `${price(addon.annualPrice)} / year`}
              </button>
            ))}
          </div>
          <Button
            size="sm"
            variant={addon.trialAvailable ? "outline" : "default"}
            disabled={busy !== null}
            onClick={() =>
              addon.mpesaPrompt
                ? setMpesaOpen(true)
                : post({ action: "checkout", interval: period, method: "mpesa" }, "mpesa")
            }
          >
            {busy === "mpesa" ? "Opening…" : "Pay with M-Pesa"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => post({ action: "checkout", interval: period, method: "card" }, "card")}
          >
            {busy === "card" ? "Opening…" : "Pay by card"}
          </Button>
        </div>
      )}
      {paid && addon.renewsByCard && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => post({ action: "cancel" }, "cancel")}
        >
          {busy === "cancel" ? "Cancelling…" : "Stop renewing"}
        </Button>
      )}
      {mpesaOpen && (
        <MpesaPayDialog
          token={token}
          purpose="addon"
          interval={period}
          title="Pay for your online store with M-Pesa"
          paybill={Boolean(addon.mpesaPaybill)}
          amountLabel={period === "annually" ? `${price(addon.annualPrice)} for one year` : `${price(addon.monthlyPrice)} for one month`}
          onClose={() => setMpesaOpen(false)}
          onPaid={refreshStore}
        />
      )}
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Card payments renew by themselves; M-Pesa covers one period at a time. Paying early never loses days.
      </p>
    </div>
  );
}
