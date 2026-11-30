import 'server-only';
import { supabaseAdmin } from '@/lib/supabase-client';
import { sendEmail } from '@/lib/email/smtp-client';
import { fetchCustomerId, listSuccessfulTransactions, planCodeOf } from '@/lib/paystack.server';
import { relayTargetFor } from '@/lib/paystack-relay.server';
import { recordBillingEvent } from '@/lib/billing.server';
import { getOnlineStoreAccess } from '@/lib/entitlements/entitlement-service.server';
import {
  addonIntervalForPlanCode,
  applyStoreAddonPayment,
  getAddonPrice,
  type StoreAddon,
} from '@/lib/store-addon.server';
import { getOrgUrlFor } from '@/lib/urls';
import type { Organization } from '@/lib/types';
import logger from '@/lib/logger';

// Run once a day by the Paystack renewals cron, in this order:
// 1. record any add-on card renewal the webhook missed;
// 2. email owners whose trial or M-Pesa period ends within REMIND_DAYS;
// 3. switch off websites nothing pays for any more (exempt, included and
//    plan-lapsed workspaces are left alone).

const DAY_MS = 24 * 60 * 60 * 1000;
const REMIND_DAYS = 3;
const LOOKBACK_DAYS = 7;
const LAPSED_BEHIND_DAYS = 45;

type OrgForEmail = Pick<Organization, 'id' | 'name' | 'slug' | 'customDomain' | 'customDomainStatus'>;

export interface StoreAddonJobsResult {
  renewalsApplied: number;
  remindersSent: number;
  storesSwitchedOff: number;
  failed: number;
}

export async function runStoreAddonJobs(now: Date = new Date()): Promise<StoreAddonJobsResult> {
  const result: StoreAddonJobsResult = { renewalsApplied: 0, remindersSent: 0, storesSwitchedOff: 0, failed: 0 };
  // Until migration 20261202_01 has run there is no add-on (and live stores aren't marked
  // exempt yet), so switching off "unpaid" stores would close stores that never had to pay.
  if (!(await getAddonPrice())) return result;
  const steps: [keyof StoreAddonJobsResult, () => Promise<number>][] = [
    ['renewalsApplied', () => reconcileAddonRenewals(now)],
    ['remindersSent', () => sendAddonReminders(now)],
    ['storesSwitchedOff', () => switchOffUnpaidStores()],
  ];
  for (const [key, step] of steps) {
    try {
      result[key] = await step();
    } catch (err) {
      result.failed += 1;
      logger.error('[store addon jobs] step failed', { step: key, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

async function reconcileAddonRenewals(now: Date): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('StoreAddon')
    .select('organizationId, paidThrough')
    .not('paystackPlanCode', 'is', null)
    .gt('paidThrough', new Date(now.getTime() - LAPSED_BEHIND_DAYS * DAY_MS).toISOString())
    .lt('paidThrough', new Date(now.getTime() + 2 * DAY_MS).toISOString());
  if (error) throw new Error(error.message);

  let applied = 0;
  for (const addon of (data ?? []) as Pick<StoreAddon, 'organizationId' | 'paidThrough'>[]) {
    const { data: org } = await supabaseAdmin.from('Organization').select('paystackCustomerCode').eq('id', addon.organizationId).maybeSingle();
    const customerCode = (org as { paystackCustomerCode?: string | null } | null)?.paystackCustomerCode;
    if (!customerCode) continue;
    const customerId = await fetchCustomerId(customerCode);
    if (customerId === null) continue;
    const from = new Date(Date.parse(addon.paidThrough as string) - LOOKBACK_DAYS * DAY_MS).toISOString();
    const list = await listSuccessfulTransactions(customerId, from);
    if (!list.ok) throw new Error(list.error);

    for (const tx of list.data) {
      if (tx.status !== 'success' || !tx.reference || relayTargetFor(tx.reference)) continue;
      const interval = await addonIntervalForPlanCode(planCodeOf(tx.plan) ?? planCodeOf(tx.plan_object));
      if (!interval) continue; // a plan payment, handled by the plan's own check
      if (await alreadyApplied(tx.reference)) continue;
      await applyStoreAddonPayment({
        organizationId: addon.organizationId,
        interval,
        reference: tx.reference,
        paystackPlanCode: planCodeOf(tx.plan) ?? planCodeOf(tx.plan_object),
      });
      logger.warn('[store addon jobs] applied a renewal the webhook missed', { organizationId: addon.organizationId, reference: tx.reference });
      applied += 1;
    }
  }
  return applied;
}

async function alreadyApplied(reference: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from('BillingEvent').select('id').eq('reference', reference).eq('eventType', 'store_addon.applied').maybeSingle();
  return Boolean(data);
}

async function sendAddonReminders(now: Date): Promise<number> {
  const { data, error } = await supabaseAdmin.from('StoreAddon').select('*').is('paystackPlanCode', null);
  if (error) throw new Error(error.message);

  let sent = 0;
  for (const addon of (data ?? []) as StoreAddon[]) {
    // Remind about the last day of access before grace: the trial's end or the paid period's end.
    const endsAt = [addon.paidThrough, addon.trialEnd].filter((d): d is string => Boolean(d)).sort().pop();
    if (!endsAt) continue;
    const left = Date.parse(endsAt) - now.getTime();
    if (left <= 0 || left > REMIND_DAYS * DAY_MS) continue;

    const reference = `store_addon.reminder:${addon.organizationId}:${endsAt}`;
    const { data: already } = await supabaseAdmin.from('BillingEvent').select('id').eq('reference', reference).limit(1).maybeSingle();
    if (already) continue;
    if ((await getOnlineStoreAccess(addon.organizationId)) !== 'addon') continue; // exempt or included: nothing to pay

    const org = await orgForEmail(addon.organizationId, true);
    if (!org) continue;
    const date = new Date(endsAt).toLocaleDateString('en-KE', { day: 'numeric', month: 'long', year: 'numeric' });
    const trial = !addon.paidThrough || Date.parse(addon.paidThrough) < Date.parse(endsAt);
    const ok = await emailAdmins(org, {
      subject: trial ? `Your online store's free trial ends on ${date}` : `Your online store is paid until ${date}`,
      heading: trial ? 'Keep your website running' : 'Time to renew your website',
      body: trial
        ? `The free trial of your online store ends on <strong>${date}</strong>. Pay for it to keep your website open to shoppers.`
        : `Your online store is paid until <strong>${date}</strong>. M-Pesa payments don't renew by themselves, so pay again before then to keep your website open.`,
      button: 'Pay for the online store',
    });
    if (ok) {
      await recordBillingEvent({ eventType: 'store_addon.reminder', reference, organizationId: addon.organizationId, payload: { endsAt } });
      sent += 1;
    }
  }
  return sent;
}

async function switchOffUnpaidStores(): Promise<number> {
  const { data, error } = await supabaseAdmin.from('Organization').select('id').eq('storeEnabled', true);
  if (error) throw new Error(error.message);

  let switchedOff = 0;
  for (const { id } of (data ?? []) as { id: string }[]) {
    const access = await getOnlineStoreAccess(id);
    if (access !== 'none' && access !== 'switched_off') continue;
    const { error: updateError } = await supabaseAdmin.from('Organization').update({ storeEnabled: false }).eq('id', id).eq('storeEnabled', true);
    if (updateError) throw new Error(updateError.message);
    switchedOff += 1;
    const addon = await supabaseAdmin.from('StoreAddon').select('trialEnd, paidThrough').eq('organizationId', id).maybeSingle();
    await recordBillingEvent({ eventType: 'store_addon.switched_off', organizationId: id, payload: { access, addon: addon.data ?? null } });
    if (access === 'none') {
      const org = await orgForEmail(id, false);
      if (org) {
        await emailAdmins(org, {
          subject: 'Your online store is now off',
          heading: 'Your website is off',
          body: 'Your online store has no paid period or trial left, so your website is now closed to shoppers. Your products, orders and settings are kept: pay for the online store and switch it back on whenever you are ready.',
          button: 'Turn my website back on',
        });
      }
    }
    logger.info('[store addon jobs] switched off a website nothing pays for', { organizationId: id, access });
  }
  return switchedOff;
}

async function orgForEmail(id: string, onlyIfLive: boolean): Promise<OrgForEmail | null> {
  let query = supabaseAdmin.from('Organization').select('id, name, slug, customDomain, customDomainStatus').eq('id', id);
  if (onlyIfLive) query = query.eq('storeEnabled', true);
  const { data } = await query.maybeSingle();
  return (data as OrgForEmail | null) ?? null;
}

async function emailAdmins(org: OrgForEmail, msg: { subject: string; heading: string; body: string; button: string }): Promise<boolean> {
  const { data: admins } = await supabaseAdmin.from('User').select('email').eq('organizationId', org.id).eq('role', 'admin');
  const emails = ((admins ?? []) as { email?: string | null }[]).map((a) => a.email).filter((e): e is string => Boolean(e));
  const url = getOrgUrlFor(org, '/online-store');
  let delivered = false;
  for (const to of emails) {
    const sent = await sendEmail({
      to,
      subject: msg.subject,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
          <h2>${msg.heading}</h2>
          <p>${msg.body}</p>
          <p style="text-align: center; padding: 16px;"><a href="${url}" style="background: #7c3aed; color: #fff; padding: 12px 20px; border-radius: 8px; text-decoration: none; font-weight: bold;">${msg.button}</a></p>
        </div>`.trim(),
      text: `${msg.body.replace(/<[^>]+>/g, '')} ${url}`,
    });
    delivered ||= sent.ok;
  }
  if (!delivered && emails.length) logger.warn('[store addon jobs] email failed', { organizationId: org.id, subject: msg.subject });
  return delivered;
}

