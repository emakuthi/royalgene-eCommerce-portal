'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Building2, CheckCircle2, Clock, Database, Globe, HardDrive, Package, PauseCircle, Plus, Receipt, RotateCcw, Settings2, ShieldCheck, Trash2, Users, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import StatCard from '@/components/ui/stat-card';
import PortalHeader from '@/components/portal/PortalHeader';
import { PortalProtected } from '@/components/portal-protected';
import { useHydratedAuth } from '@/lib/hooks';
import {
  createPlatformPlan,
  deletePlatformOrganization,
  getPlanEntitlements,
  getPlatformCapacity,
  getPlatformOrgDomain,
  getPlatformOverview,
  getPlatformSelfSignupEnabled,
  listPlatformOrganizations,
  listPlatformPlans,
  manageOrganizationSubscription,
  removePlatformOrgDomain,
  restorePlatformOrganization,
  setPlatformOrgDomain,
  setPlatformSelfSignupEnabled,
  setPlatformAllowAllMobileLogins,
  setPlatformMinAppVersionCode,
  setPlatformMinIosVersionCode,
  setPlatformPlayLiveVersionCode,
  syncPlatformPlanBilling,
  updatePlanEntitlements,
  updatePlatformOrganization,
  updatePlatformPlan,
  filterWorkspaces,
  workspaceUsage,
  type OrganizationWithCounts,
  type WorkspaceFilter,
  type PlatformCapacity,
  type PlatformOverview,
  type PlanEntitlementRow,
} from '@/lib/platform';
import { DomainManager } from '@/components/domain/DomainManager';
import { TenantUsersPanel } from './tenant-users-panel';
import { TenantUsagePanel } from './tenant-usage-panel';
import { WhatsappPanel } from './whatsapp-panel';
import { AddonPricePanel } from './addon-price-panel';
import { MpesaPaymentsPanel } from './mpesa-payments-panel';
import { TwoFactorPanel } from './two-factor-panel';
import type { DomainState } from '@/lib/domains';
import type { Organization, PlatformPlan } from '@/lib/types';

/** Fixed id of the grandfathered default tenant — never deletable. */
const DEFAULT_ORGANIZATION_ID = '00000000-0000-0000-0000-000000000001';
import { FeatureCode, LimitCode, WIRED_FEATURE_CODES, WIRED_LIMIT_CODES } from '@/lib/entitlements/feature-codes';
import { FEATURE_LABELS } from '@/components/entitlements/feature-labels';

function formatKes(kobo: number): string {
  return `KES ${(kobo / 100).toLocaleString('en-KE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 GB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toLocaleString('en-KE', { maximumFractionDigits: 1 })} GB`;
  return `${(bytes / 1024 ** 2).toLocaleString('en-KE', { maximumFractionDigits: 1 })} MB`;
}

const LIMIT_CODE_LABELS: Record<string, string> = {
  USERS: 'team members',
  BRANCHES: 'branches/shops',
  PRODUCTS: 'products',
  MONTHLY_TRANSACTIONS: 'monthly transactions',
  STORAGE_GB: 'storage',
};

const STATUS_STYLES: Record<Organization['status'], string> = {
  active: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  pending_verification: 'bg-amber-50 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
  suspended: 'bg-red-50 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  cancelled: 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400',
};

const PLAN_TIERS: Organization['planTier'][] = ['free', 'starter', 'business', 'pro', 'enterprise', 'legacy'];

const USAGE_LABEL = { active: 'In use', quiet: 'Quiet 30+ days', unused: 'Never used' } as const;
const USAGE_STYLE = {
  active: 'text-emerald-700 dark:text-emerald-300',
  quiet: 'text-amber-700 dark:text-amber-300',
  unused: 'text-gray-500 dark:text-gray-400',
} as const;

const shortDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** What the workspace is really billed on: limits come from its subscription, not from planTier. */
function PlanCell({ org }: { org: OrganizationWithCounts }) {
  if (org.planTier === 'legacy') {
    return <div className="text-sm text-gray-900 dark:text-white">Exempt<div className="text-xs text-gray-500 dark:text-gray-400">Not billed</div></div>;
  }
  const sub = org.subscription;
  if (!sub) return <div className="text-sm text-gray-500 dark:text-gray-400">No subscription</div>;
  // A trial row can stay 'trialing' after its end date until the daily check moves it on.
  const trialOver = sub.status === 'trialing' && Boolean(sub.trialEnd) && Date.parse(sub.trialEnd as string) < Date.now();
  const detail =
    trialOver ? `Trial ended ${shortDate(sub.trialEnd)}`
      : sub.status === 'trialing' ? `Trial · ends ${shortDate(sub.trialEnd)}`
      : sub.status === 'active' ? `Paid to ${shortDate(org.paidThrough ?? sub.currentPeriodEnd)}`
        : sub.status === 'expired' ? 'Trial ended'
          : sub.status === 'past_due' ? 'Payment overdue'
            : sub.status === 'suspended' ? 'Suspended'
              : 'Cancelled';
  const tone = !trialOver && (sub.status === 'trialing' || sub.status === 'active') ? 'text-gray-500 dark:text-gray-400' : 'text-red-600 dark:text-red-400';
  return (
    <div className="text-sm text-gray-900 dark:text-white whitespace-nowrap">
      {sub.planName ?? 'No plan'}
      <div className={`text-xs ${tone}`}>{detail}</div>
    </div>
  );
}

type ConfirmAsk = { title: string; body: string; action: string; danger?: boolean; run: () => Promise<void> };

function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative w-11 h-6 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-[hsl(var(--ring))] focus:ring-offset-2 disabled:opacity-50
        ${checked ? 'bg-[hsl(var(--primary))]' : 'bg-gray-200 dark:bg-gray-700'}`}
    >
      <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0'}`} />
    </button>
  );
}

function ServerDiskBar({ disk, loading }: { disk: PlatformCapacity['serverDisk']; loading: boolean }) {
  if (loading) return <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">Loading server disk…</p>;
  if (!disk) return <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">Server disk usage isn't available on this host.</p>;
  const tone = disk.usedPercent >= 90 ? 'bg-red-600' : disk.usedPercent >= 80 ? 'bg-amber-500' : 'bg-emerald-600';
  return (
    <div className="mb-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
        <h3 className="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-gray-500" />
          Server disk (VPS)
        </h3>
        <span className="text-sm text-gray-600 dark:text-gray-300">
          {formatBytes(disk.usedBytes)} of {formatBytes(disk.totalBytes)} used · <strong>{formatBytes(disk.freeBytes)} free</strong>
        </span>
      </div>
      <div
        className="h-3 w-full rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden"
        role="progressbar"
        aria-valuenow={disk.usedPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Server disk used"
      >
        <div className={`h-full ${tone}`} style={{ width: `${Math.min(100, disk.usedPercent)}%` }} />
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
        {disk.usedPercent}% full. Shared by the database, uploaded photos and every app on the server.
      </p>
    </div>
  );
}

function Section({ title, description, actions, children }: { title: string; description?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-[hsl(var(--border))] overflow-hidden">
      <div className="px-4 sm:px-6 py-5 border-b border-[hsl(var(--border))] flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h2>
          {description && <p className="text-sm text-gray-500 dark:text-gray-400 mt-0.5">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
      </div>
      <div className="px-4 sm:px-6 py-5">{children}</div>
    </div>
  );
}

const TABS = [
  { id: 'workspaces', label: 'Workspaces', icon: Building2 },
  { id: 'payments', label: 'Payments', icon: Receipt },
  { id: 'plans', label: 'Plans', icon: Package },
  { id: 'settings', label: 'Settings', icon: Settings2 },
  { id: 'system', label: 'System', icon: HardDrive },
] as const;
type TabId = (typeof TABS)[number]['id'];
const isTabId = (v: string | null): v is TabId => TABS.some((t) => t.id === v);

function PlatformAdminConsole() {
  const { token } = useHydratedAuth();
  const [tab, setTab] = useState<TabId>('workspaces');
  // ?tab= keeps the open tab across reloads and makes a tab linkable.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('tab');
    if (isTabId(fromUrl)) setTab(fromUrl);
  }, []);
  const openTab = (next: TabId) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url);
  };
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [capacity, setCapacity] = useState<PlatformCapacity | null>(null);
  const [organizations, setOrganizations] = useState<OrganizationWithCounts[]>([]);
  const [orgFilter, setOrgFilter] = useState<WorkspaceFilter>({ query: '', status: 'all', plan: 'all', usage: 'all' });
  const shownOrganizations = useMemo(() => filterWorkspaces(organizations, orgFilter), [organizations, orgFilter]);
  const [selfSignupEnabled, setSelfSignupEnabledState] = useState(true);
  const [signupToggleBusy, setSignupToggleBusy] = useState(false);
  const [allowAllMobileLogins, setAllowAllMobileLoginsState] = useState(false);
  const [mobileGateToggleBusy, setMobileGateToggleBusy] = useState(false);
  // Force update: builds below minAppVersionCode are blocked until updated.
  const [minAppVersionCode, setMinAppVersionCodeState] = useState(0);
  const [minVersionDraft, setMinVersionDraft] = useState('');
  const [minIosVersionCode, setMinIosVersionCodeState] = useState(0);
  const [minIosVersionDraft, setMinIosVersionDraft] = useState('');
  const [latestRelease, setLatestRelease] = useState<{ versionCode: number; versionName: string } | null>(null);
  const [minVersionBusy, setMinVersionBusy] = useState(false);
  const [playLiveVersionCode, setPlayLiveVersionCodeState] = useState(0);
  const [playLiveDraft, setPlayLiveDraft] = useState('');
  // A minimum newer than Play's build, waiting for the admin to confirm it.
  const [pendingMinVersion, setPendingMinVersion] = useState<number | null>(null);
  const [orgBusyId, setOrgBusyId] = useState<string | null>(null);
  const [plans, setPlans] = useState<PlatformPlan[]>([]);
  const [planDialogOpen, setPlanDialogOpen] = useState(false);
  const [planBusyId, setPlanBusyId] = useState<string | null>(null);
  const [creatingPlan, setCreatingPlan] = useState(false);
  const [newPlan, setNewPlan] = useState({
    tier: 'starter' as PlatformPlan['tier'],
    code: '',
    name: '',
    description: '',
    monthlyPriceKes: '',
    annualPriceKes: '',
    monthlyPriceUsd: '',
    annualPriceUsd: '',
    maxShops: '',
    maxUsers: '',
  });

  // Entitlements matrix editor
  const [entitlementsPlanId, setEntitlementsPlanId] = useState<string | null>(null);
  const [entitlementRows, setEntitlementRows] = useState<PlanEntitlementRow[]>([]);
  const [entitlementsLoading, setEntitlementsLoading] = useState(false);
  const [entitlementsSaving, setEntitlementsSaving] = useState(false);

  // Manage-subscription dialog
  const [subDialogOrg, setSubDialogOrg] = useState<OrganizationWithCounts | null>(null);
  const [subAssignPlanId, setSubAssignPlanId] = useState('');
  const [subExtraDays, setSubExtraDays] = useState('14');
  const [subBusy, setSubBusy] = useState(false);

  // Manage-tenant dialog (name + custom domain + delete)
  const [manageOrg, setManageOrg] = useState<OrganizationWithCounts | null>(null);
  const [manageName, setManageName] = useState('');
  const [manageBusy, setManageBusy] = useState(false);
  const [manageDomain, setManageDomain] = useState<DomainState | null>(null);
  const [manageDomainLoading, setManageDomainLoading] = useState(false);

  // Soft-deleted tenants
  const [showDeleted, setShowDeleted] = useState(false);
  const [deletedOrgs, setDeletedOrgs] = useState<OrganizationWithCounts[]>([]);
  const [deletedLoading, setDeletedLoading] = useState(false);

  // One confirm step for actions that lock people out or change billing.
  const [confirmAsk, setConfirmAsk] = useState<ConfirmAsk | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const runConfirmed = async () => {
    if (!confirmAsk) return;
    setConfirmBusy(true);
    await confirmAsk.run();
    setConfirmBusy(false);
    setConfirmAsk(null);
  };

  // Permanent-delete confirmation
  const [purgeTarget, setPurgeTarget] = useState<OrganizationWithCounts | null>(null);
  const [purgeConfirm, setPurgeConfirm] = useState('');
  const [purgeBusy, setPurgeBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    const [overviewRes, capacityRes, orgsRes, settingsRes, plansRes] = await Promise.all([
      getPlatformOverview(token),
      getPlatformCapacity(token),
      listPlatformOrganizations(token),
      getPlatformSelfSignupEnabled(token),
      listPlatformPlans(token),
    ]);
    if (overviewRes.success && overviewRes.data) setOverview(overviewRes.data);
    if (capacityRes.success && capacityRes.data) setCapacity(capacityRes.data);
    if (orgsRes.success && orgsRes.data) setOrganizations(orgsRes.data);
    if (settingsRes.success && settingsRes.data) {
      setSelfSignupEnabledState(settingsRes.data.selfSignupEnabled);
      setAllowAllMobileLoginsState(Boolean(settingsRes.data.allowAllMobileLogins));
      const min = Number(settingsRes.data.minAppVersionCode) || 0;
      setMinAppVersionCodeState(min);
      setMinVersionDraft(min > 0 ? String(min) : '');
      const minIos = Number(settingsRes.data.minIosVersionCode) || 0;
      setMinIosVersionCodeState(minIos);
      setMinIosVersionDraft(minIos > 0 ? String(minIos) : '');
      const playLive = Number(settingsRes.data.playLiveVersionCode) || 0;
      setPlayLiveVersionCodeState(playLive);
      setPlayLiveDraft(playLive > 0 ? String(playLive) : '');
    }
    // Public feed — the newest published build, to offer "require latest".
    fetch('/api/mobile/app/latest-version?platform=android')
      .then((r) => r.json())
      .then((j) => setLatestRelease(j?.data ? { versionCode: j.data.versionCode, versionName: j.data.versionName } : null))
      .catch(() => setLatestRelease(null));
    if (plansRes.success && plansRes.data) setPlans(plansRes.data);
    if (!overviewRes.success || !capacityRes.success || !orgsRes.success || !settingsRes.success || !plansRes.success) {
      toast.error('Failed to load some platform data');
    }
    setLoading(false);
  }, [token]);

  useEffect(() => { void loadAll(); }, [loadAll]);

  const toggleSelfSignup = async (next: boolean) => {
    setSignupToggleBusy(true);
    const res = await setPlatformSelfSignupEnabled(token, next);
    if (res.success) {
      setSelfSignupEnabledState(next);
      toast.success(next ? 'Self-onboarding enabled' : 'Self-onboarding disabled');
    } else {
      toast.error(res.error || 'Failed to update setting');
    }
    setSignupToggleBusy(false);
  };

  const toggleAllowAllMobileLogins = async (next: boolean) => {
    setMobileGateToggleBusy(true);
    const res = await setPlatformAllowAllMobileLogins(token, next);
    if (res.success) {
      setAllowAllMobileLoginsState(next);
      toast.success(next ? 'Mobile access gate bypassed' : 'Mobile access gate enforced');
    } else {
      toast.error(res.error || 'Failed to update setting');
    }
    setMobileGateToggleBusy(false);
  };

  const requestMinAppVersion = (next: number) => {
    if (next > playLiveVersionCode) setPendingMinVersion(next);
    else saveMinAppVersion(next);
  };

  const savePlayLiveVersion = async (next: number) => {
    setMinVersionBusy(true);
    const res = await setPlatformPlayLiveVersionCode(token, next);
    if (res.success && res.data) {
      const playLive = Number(res.data.playLiveVersionCode) || 0;
      setPlayLiveVersionCodeState(playLive);
      setPlayLiveDraft(playLive > 0 ? String(playLive) : '');
      toast.success(`Google Play build recorded as ${playLive}`);
    } else {
      toast.error(res.error || 'Failed to save the Google Play build');
    }
    setMinVersionBusy(false);
  };

  const saveMinAppVersion = async (next: number, confirmAheadOfPlay = false) => {
    setPendingMinVersion(null);
    setMinVersionBusy(true);
    const res = await setPlatformMinAppVersionCode(token, next, confirmAheadOfPlay);
    if (res.success && res.data) {
      const min = Number(res.data.minAppVersionCode) || 0;
      setMinAppVersionCodeState(min);
      setMinVersionDraft(min > 0 ? String(min) : '');
      toast.success(min > 0 ? `Apps older than build ${min} must now update` : 'Force update turned off');
    } else {
      toast.error(res.error || 'Failed to update minimum version');
    }
    setMinVersionBusy(false);
  };

  const saveMinIosVersion = async (next: number) => {
    setMinVersionBusy(true);
    const res = await setPlatformMinIosVersionCode(token, next);
    if (res.success && res.data) {
      const min = Number(res.data.minIosVersionCode) || 0;
      setMinIosVersionCodeState(min);
      setMinIosVersionDraft(min > 0 ? String(min) : '');
      toast.success(min > 0 ? `iPhones older than build ${min} must now update` : 'iOS force update turned off');
    } else {
      toast.error(res.error || 'Failed to update the iOS minimum');
    }
    setMinVersionBusy(false);
  };

  const updateOrgStatus = async (org: OrganizationWithCounts, status: Organization['status']) => {
    setOrgBusyId(org.id);
    const res = await updatePlatformOrganization(token, org.id, { status });
    if (res.success && res.data) {
      setOrganizations((prev) => prev.map((o) => (o.id === org.id ? { ...o, ...res.data } : o)));
      setManageOrg((prev) => (prev?.id === org.id ? { ...prev, ...res.data } : prev));
      toast.success(`${org.name} is now ${status.replace('_', ' ')}`);
    } else {
      toast.error(res.error || 'Failed to update organization');
    }
    setOrgBusyId(null);
  };

  const togglePlanActive = async (plan: PlatformPlan) => {
    setPlanBusyId(plan.id);
    const res = await updatePlatformPlan(token, plan.id, { isActive: !plan.isActive });
    if (res.success && res.data) {
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, ...res.data } : p)));
      toast.success(`${plan.name} is now ${res.data.isActive ? 'active' : 'inactive'}`);
    } else {
      toast.error(res.error || 'Failed to update plan');
    }
    setPlanBusyId(null);
  };

  const syncPlanBilling = async (plan: PlatformPlan) => {
    setPlanBusyId(plan.id);
    const res = await syncPlatformPlanBilling(token, plan.id);
    if (res.success && res.data) {
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, ...res.data } : p)));
      const nowSynced = res.data.paystackMonthlyPlanCode && res.data.paystackAnnualPlanCode;
      if (nowSynced) toast.success(`${plan.name} billing codes synced with Paystack`);
      else toast.error(res.message || 'Paystack is not configured — codes still missing');
    } else {
      toast.error(res.error || 'Failed to sync billing codes');
    }
    setPlanBusyId(null);
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    const monthlyPriceKobo = Math.round(parseFloat(newPlan.monthlyPriceKes) * 100);
    const annualPriceKobo = Math.round(parseFloat(newPlan.annualPriceKes) * 100);
    if (!newPlan.name || !Number.isFinite(monthlyPriceKobo) || !Number.isFinite(annualPriceKobo)) {
      toast.error('Name and both prices are required');
      return;
    }
    setCreatingPlan(true);
    const res = await createPlatformPlan(token, {
      tier: newPlan.tier,
      code: newPlan.code || undefined,
      name: newPlan.name,
      description: newPlan.description || undefined,
      monthlyPriceKobo,
      annualPriceKobo,
      monthlyPriceUSD: newPlan.monthlyPriceUsd ? Math.round(parseFloat(newPlan.monthlyPriceUsd) * 100) : null,
      annualPriceUSD: newPlan.annualPriceUsd ? Math.round(parseFloat(newPlan.annualPriceUsd) * 100) : null,
      maxShops: newPlan.maxShops ? Number(newPlan.maxShops) : null,
      maxUsers: newPlan.maxUsers ? Number(newPlan.maxUsers) : null,
    });
    if (res.success && res.data) {
      setPlans((prev) => [...prev, res.data as PlatformPlan]);
      toast.success(`Plan "${res.data.name}" created`);
      setPlanDialogOpen(false);
      setNewPlan({ tier: 'starter', code: '', name: '', description: '', monthlyPriceKes: '', annualPriceKes: '', monthlyPriceUsd: '', annualPriceUsd: '', maxShops: '', maxUsers: '' });
    } else {
      toast.error(res.error || 'Failed to create plan');
    }
    setCreatingPlan(false);
  };

  const loadEntitlements = async (planId: string) => {
    setEntitlementsPlanId(planId);
    setEntitlementsLoading(true);
    const res = await getPlanEntitlements(token, planId);
    if (res.success && res.data) setEntitlementRows(res.data);
    else toast.error(res.error || 'Failed to load entitlements');
    setEntitlementsLoading(false);
  };

  const updateEntitlementRow = (code: string, patch: Partial<Pick<PlanEntitlementRow, 'enabled' | 'limitValue'>>) => {
    setEntitlementRows((prev) => {
      const existing = prev.find((r) => r.code === code);
      if (existing) return prev.map((r) => (r.code === code ? { ...r, ...patch } : r));
      return [...prev, { id: `new-${code}`, planId: entitlementsPlanId!, code, enabled: true, limitValue: null, ...patch }];
    });
  };

  const saveEntitlements = async () => {
    if (!entitlementsPlanId) return;
    setEntitlementsSaving(true);
    const patches = entitlementRows.map((r) => ({ code: r.code, enabled: r.enabled, limitValue: r.limitValue }));
    const res = await updatePlanEntitlements(token, entitlementsPlanId, patches);
    if (res.success && res.data) {
      setEntitlementRows(res.data);
      toast.success('Entitlements saved');
    } else {
      toast.error(res.error || 'Failed to save entitlements');
    }
    setEntitlementsSaving(false);
  };

  const runSubscriptionAction = async (action: 'assignPlan' | 'extendTrial' | 'suspend' | 'reactivate') => {
    if (!subDialogOrg) return;
    setSubBusy(true);
    const res = await manageOrganizationSubscription(
      token,
      subDialogOrg.id,
      action === 'assignPlan'
        ? { action, planId: subAssignPlanId }
        : action === 'extendTrial'
          ? { action, extraDays: Number(subExtraDays) || 14 }
          : { action },
    );
    if (res.success) {
      toast.success('Subscription updated');
      void loadAll();
      setSubDialogOrg(null);
    } else {
      toast.error(res.error || 'Failed to update subscription');
    }
    setSubBusy(false);
  };

  const toggleBillingExempt = async (exempt: boolean) => {
    if (!subDialogOrg) return;
    setSubBusy(true);
    const res = await manageOrganizationSubscription(token, subDialogOrg.id, { action: 'setExempt', exempt });
    if (res.success) {
      const planTier = (res.data as { planTier: Organization['planTier'] }).planTier;
      toast.success(exempt ? `${subDialogOrg.name} is exempt from billing` : `${subDialogOrg.name} is billed again (${planTier} plan)`);
      setSubDialogOrg((prev) => (prev ? { ...prev, planTier } : prev));
      void loadAll();
    } else {
      toast.error(res.error || 'Failed to update billing exemption');
    }
    setSubBusy(false);
  };

  // ── Manage-tenant dialog ────────────────────────────────────────────────
  const openManage = (org: OrganizationWithCounts) => {
    setManageOrg(org);
    setManageName(org.name);
    setManageDomain(null);
    setManageDomainLoading(true);
    getPlatformOrgDomain(token, org.id).then((res) => {
      if (res.success && res.data) setManageDomain(res.data);
      setManageDomainLoading(false);
    });
  };

  const applyOrgUpdate = (updated: Organization) => {
    setOrganizations((prev) => prev.map((o) => (o.id === updated.id ? { ...o, ...updated } : o)));
    setManageOrg((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
  };

  const saveManageName = async () => {
    if (!manageOrg || manageName.trim() === manageOrg.name) return;
    setManageBusy(true);
    const res = await updatePlatformOrganization(token, manageOrg.id, { name: manageName.trim() });
    if (res.success && res.data) {
      applyOrgUpdate(res.data);
      toast.success('Name updated');
    } else {
      toast.error(res.error || 'Failed to update name');
    }
    setManageBusy(false);
  };

  const refreshManageDomain = async () => {
    if (!manageOrg) return;
    setManageBusy(true);
    const res = await getPlatformOrgDomain(token, manageOrg.id);
    if (res.success && res.data) {
      setManageDomain(res.data);
      applyOrgUpdate({ ...manageOrg, customDomain: res.data.domain, customDomainStatus: res.data.status } as Organization);
    } else {
      toast.error(res.error || 'Failed to check domain');
    }
    setManageBusy(false);
  };

  const addManageDomain = async (domain: string) => {
    if (!manageOrg) return;
    setManageBusy(true);
    const res = await setPlatformOrgDomain(token, manageOrg.id, domain);
    if (res.success && res.data) {
      setManageDomain(res.data);
      applyOrgUpdate({ ...manageOrg, customDomain: res.data.domain, customDomainStatus: res.data.status } as Organization);
      toast.success('Domain added — share the DNS records below with the workspace owner');
    } else {
      toast.error(res.error || 'Failed to add domain');
    }
    setManageBusy(false);
  };

  const removeManageDomain = async () => {
    if (!manageOrg) return;
    setManageBusy(true);
    const res = await removePlatformOrgDomain(token, manageOrg.id);
    if (res.success) {
      setManageDomain({ domain: null, status: null, instructions: null });
      applyOrgUpdate({ ...manageOrg, customDomain: null, customDomainStatus: null } as Organization);
      toast.success('Domain removed');
    } else {
      toast.error(res.error || 'Failed to remove domain');
    }
    setManageBusy(false);
  };

  // ── Soft-delete / restore / purge ──────────────────────────────────────
  const loadDeleted = useCallback(async () => {
    if (!token) return;
    setDeletedLoading(true);
    const res = await listPlatformOrganizations(token, { includeDeleted: true });
    if (res.success && res.data) setDeletedOrgs(res.data.filter((o) => o.deletedAt));
    setDeletedLoading(false);
  }, [token]);

  useEffect(() => {
    if (showDeleted) void loadDeleted();
  }, [showDeleted, loadDeleted]);

  const softDeleteOrg = async (org: OrganizationWithCounts) => {
    setOrgBusyId(org.id);
    const res = await deletePlatformOrganization(token, org.id);
    if (res.success) {
      setOrganizations((prev) => prev.filter((o) => o.id !== org.id));
      setManageOrg((prev) => (prev?.id === org.id ? null : prev));
      toast.success(`${org.name} deleted — recoverable from "Show deleted"`);
      void loadAll();
      if (showDeleted) void loadDeleted();
    } else {
      toast.error(res.error || 'Failed to delete workspace');
    }
    setOrgBusyId(null);
  };

  const restoreOrg = async (org: OrganizationWithCounts) => {
    setOrgBusyId(org.id);
    const res = await restorePlatformOrganization(token, org.id);
    if (res.success) {
      toast.success(`${org.name} restored`);
      void loadAll();
      void loadDeleted();
    } else {
      toast.error(res.error || 'Failed to restore workspace');
    }
    setOrgBusyId(null);
  };

  const confirmPurge = async () => {
    if (!purgeTarget) return;
    setPurgeBusy(true);
    const res = await deletePlatformOrganization(token, purgeTarget.id, { purge: true, confirm: purgeConfirm.trim() });
    if (res.success) {
      toast.success(`${purgeTarget.name} permanently deleted`);
      setDeletedOrgs((prev) => prev.filter((o) => o.id !== purgeTarget.id));
      setPurgeTarget(null);
      setPurgeConfirm('');
    } else {
      toast.error(res.error || 'Purge failed');
    }
    setPurgeBusy(false);
  };

  const rootDomain = process.env.NEXT_PUBLIC_ROOT_DOMAIN || 'localhost:3001';

  return (
    <div className="w-full">
      <PortalHeader
        backHref="/dashboard"
        title="Platform admin"
        description="Every workspace on RoyalTrack: their plans, payments and the settings that apply to all of them"
        breadcrumbs={[{ label: 'Portal', href: '/dashboard' }, { label: 'Platform' }]}
      />

      <div className="px-4 sm:px-6 py-6 space-y-6 w-full">
        {!loading && (allowAllMobileLogins || (minAppVersionCode > 0 && playLiveVersionCode === 0)) && (
          <div role="alert" className="flex gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950">
            <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <ul className="space-y-1 text-sm text-amber-900 dark:text-amber-100">
              {allowAllMobileLogins && <li>Every staff member can sign in on the app, even without mobile access. Turn this off under Mobile sign-in once testing is over.</li>}
              {minAppVersionCode > 0 && playLiveVersionCode === 0 && <li>The build live on Google Play isn&apos;t recorded, so Force app update can&apos;t check that Play users have the build you require. Record it under Force app update.</li>}
            </ul>
          </div>
        )}

        {/* Overview */}
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
          <StatCard title="Workspaces" value={loading ? '-' : overview?.totalOrganizations ?? 0} icon={<Building2 className="h-8 w-8 text-pink-700" />} />
          <StatCard title="Active" value={loading ? '-' : overview?.organizationsByStatus.active ?? 0} icon={<CheckCircle2 className="h-8 w-8 text-emerald-600" />} />
          <StatCard title="Pending" value={loading ? '-' : overview?.organizationsByStatus.pending_verification ?? 0} icon={<Clock className="h-8 w-8 text-amber-500" />} />
          <StatCard title="Suspended" value={loading ? '-' : overview?.organizationsByStatus.suspended ?? 0} icon={<PauseCircle className="h-8 w-8 text-red-600" />} />
          <StatCard title="Users" value={loading ? '-' : overview?.totalUsers ?? 0} icon={<Users className="h-8 w-8 text-sky-600" />} />
          <StatCard title="Shops" value={loading ? '-' : overview?.totalShops ?? 0} icon={<ShieldCheck className="h-8 w-8 text-violet-600" />} />
        </div>

        <div className="relative border-b border-[hsl(var(--border))]">
          <div aria-hidden className="pointer-events-none absolute right-0 top-0 bottom-0 w-10 bg-gradient-to-l from-[hsl(var(--background))] sm:hidden" />
          <div role="tablist" aria-label="Platform sections" className="flex gap-1 overflow-x-auto scrollbar-none -mb-px pr-8 sm:pr-0">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={(e) => { openTab(id); e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' }); }}
                className={`flex items-center gap-2 px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition-colors
                  ${tab === id
                    ? 'border-[hsl(var(--primary))] text-[hsl(var(--primary))]'
                    : 'border-transparent text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:border-gray-300'}`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === 'system' && (
        <Section
          title="Capacity"
          description="Usage across every tenant, and the VPS disk they all share. You're emailed every day once the disk is 80% full."
        >
          <ServerDiskBar disk={capacity?.serverDisk ?? null} loading={loading} />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
            <StatCard title="Products" value={loading ? '-' : capacity?.totalProducts ?? 0} icon={<Package className="h-8 w-8 text-indigo-600" />} />
            <StatCard title="Transactions this month" value={loading ? '-' : (capacity?.monthlyTransactions ?? 0).toLocaleString()} icon={<Receipt className="h-8 w-8 text-teal-600" />} />
            <StatCard title="Storage used" value={loading ? '-' : formatBytes(capacity?.totalStorageBytes ?? 0)} icon={<Database className="h-8 w-8 text-orange-600" />} />
          </div>

          <div>
            <h3 className="text-sm font-medium text-gray-900 dark:text-white mb-2 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Tenants nearing a plan limit this month
            </h3>
            {loading ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
            ) : !capacity?.tenantsNearingLimit.length ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">No tenant has crossed a usage threshold this month.</p>
            ) : (
              <div className="space-y-2">
                {capacity.tenantsNearingLimit.map((t, i) => (
                  <div
                    key={`${t.organizationId}-${t.limitCode}-${i}`}
                    className="flex items-center justify-between text-sm px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800"
                  >
                    <span className="text-gray-900 dark:text-white font-medium">{t.organizationName}</span>
                    <span className="text-gray-500 dark:text-gray-400">
                      {LIMIT_CODE_LABELS[t.limitCode] ?? t.limitCode}
                    </span>
                    <Badge
                      className={`text-xs px-2 py-0.5 ${
                        t.threshold >= 100
                          ? 'bg-red-50 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                          : t.threshold >= 90
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300'
                            : 'bg-sky-50 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                      }`}
                    >
                      {t.threshold}%
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Section>
        )}

        {tab === 'settings' && (<>
        {/* Self-onboarding toggle */}
        <Section title="Self sign-up" description="Whether new customers can create their own workspace at /signup without your involvement">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {selfSignupEnabled ? 'Self-service signup is enabled' : 'Self-service signup is disabled'}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {selfSignupEnabled
                  ? 'Anyone can create a new organization from the /signup page.'
                  : 'The /signup page will show a closed message and new signups will be rejected.'}
              </p>
            </div>
            <Toggle checked={selfSignupEnabled} onChange={toggleSelfSignup} disabled={signupToggleBusy || loading} />
          </div>
        </Section>

        {/* Mobile access gate bypass (testing) */}
        <Section title="Mobile sign-in" description="Who can sign in on the mobile app. Normally only admins and staff given mobile access can. Let everyone in only while testing.">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className={`text-sm font-medium ${allowAllMobileLogins ? 'text-amber-700 dark:text-amber-300' : 'text-gray-900 dark:text-white'}`}>
                {allowAllMobileLogins ? 'Every staff member can sign in on the app' : 'Only admins and staff with mobile access can sign in'}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {allowAllMobileLogins
                  ? 'Anyone in an active workspace can sign in, even without mobile access. Suspended and closed workspaces are still blocked. Turn this off once testing is over.'
                  : 'Turn on to let every staff member in an active workspace sign in, e.g. for a testing phase.'}
              </p>
            </div>
            <Toggle checked={allowAllMobileLogins} onChange={toggleAllowAllMobileLogins} disabled={mobileGateToggleBusy || loading} />
          </div>
        </Section>

        {/* Force update */}
        <Section title="Force app update" description="Block app builds older than a minimum version until the user updates — Play Store installs are sent to Google Play, direct installs download the new APK. Only require a build once it is live on Google Play, or Play users will have nothing to update to.">
          <div className="space-y-3">
            <p className="text-sm font-medium text-gray-900 dark:text-white">
              {minAppVersionCode > 0 ? `Builds older than ${minAppVersionCode} must update` : 'No minimum — every build can be used'}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              {latestRelease ? `Latest direct download build: ${latestRelease.versionCode} (v${latestRelease.versionName}). Google Play can be behind this.` : 'No direct download build found.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                placeholder="Build live on Google Play"
                aria-label="Build live on Google Play"
                value={playLiveDraft}
                onChange={(e) => setPlayLiveDraft(e.target.value)}
                className="w-56"
                disabled={minVersionBusy || loading}
              />
              <Button
                variant="outline"
                disabled={minVersionBusy || loading || !/^\d+$/.test(playLiveDraft) || Number(playLiveDraft) === playLiveVersionCode}
                onClick={() => savePlayLiveVersion(Number(playLiveDraft))}
              >
                Save Play build
              </Button>
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {playLiveVersionCode > 0 ? `Live on Google Play: ${playLiveVersionCode}` : 'Live on Google Play: not recorded'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="number"
                min={0}
                inputMode="numeric"
                placeholder="Minimum build, e.g. 220"
                value={minVersionDraft}
                onChange={(e) => setMinVersionDraft(e.target.value)}
                className="w-56"
                disabled={minVersionBusy || loading}
              />
              <Button
                variant="outline"
                disabled={minVersionBusy || loading || !/^\d+$/.test(minVersionDraft) || Number(minVersionDraft) === minAppVersionCode}
                onClick={() => requestMinAppVersion(Number(minVersionDraft))}
              >
                Save
              </Button>
              {latestRelease && latestRelease.versionCode !== minAppVersionCode && (
                <Button disabled={minVersionBusy || loading} onClick={() => requestMinAppVersion(latestRelease.versionCode)}>
                  Require latest direct build ({latestRelease.versionCode})
                </Button>
              )}
              {minAppVersionCode > 0 && (
                <Button variant="outline" disabled={minVersionBusy || loading} onClick={() => saveMinAppVersion(0)}>
                  Turn off
                </Button>
              )}
            </div>
            {pendingMinVersion !== null && (
              <div role="alert" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
                <p className="text-sm text-amber-900 dark:text-amber-100">
                  {playLiveVersionCode > 0
                    ? `Google Play only has build ${playLiveVersionCode}. If you require ${pendingMinVersion}, people who installed from Play will be blocked with nothing to update to.`
                    : `The Google Play build isn't recorded, so this can't confirm Play has build ${pendingMinVersion}. If it doesn't, people who installed from Play will be blocked with nothing to update to.`}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => setPendingMinVersion(null)}>Cancel</Button>
                  <Button variant="outline" disabled={minVersionBusy} onClick={() => saveMinAppVersion(pendingMinVersion, true)}>
                    Require {pendingMinVersion} anyway
                  </Button>
                </div>
              </div>
            )}
            <div className="space-y-3 border-t border-gray-200 pt-3 dark:border-gray-700">
              <p className="text-sm font-medium text-gray-900 dark:text-white">
                {minIosVersionCode > 0 ? `iPhone builds older than ${minIosVersionCode} must update` : 'iPhone: no minimum — every build can be used'}
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                iPhone build numbers are separate from Android's. Only require a build once it is live on the App Store.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  placeholder="Minimum iPhone build, e.g. 12"
                  value={minIosVersionDraft}
                  onChange={(e) => setMinIosVersionDraft(e.target.value)}
                  className="w-56"
                  disabled={minVersionBusy || loading}
                />
                <Button
                  variant="outline"
                  disabled={minVersionBusy || loading || !/^\d+$/.test(minIosVersionDraft) || Number(minIosVersionDraft) === minIosVersionCode}
                  onClick={() => saveMinIosVersion(Number(minIosVersionDraft))}
                >
                  Save
                </Button>
                {minIosVersionCode > 0 && (
                  <Button variant="outline" disabled={minVersionBusy || loading} onClick={() => saveMinIosVersion(0)}>
                    Turn off
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Section>
        <Section title="Two-step sign-in" description="Protects this platform account: after the password, sign-in also asks for a code from an authenticator app on your phone.">
          <TwoFactorPanel token={token} />
        </Section>
        <Section title="WhatsApp" description="The WhatsApp Business account owners' daily reports are sent from. Fill this in when the provider gives you the number.">
          <WhatsappPanel token={token} />
        </Section>
        </>)}

        {tab === 'payments' && (<>
        <Section title="Online store add-on" description="What workspaces pay for their website on top of their plan (Enterprise includes it). Exempt a workspace from its usage panel below.">
          <AddonPricePanel token={token} />
        </Section>
        <Section title="M-Pesa payments" description="Plans and online stores paid to the RoyalTrack Paybill, by prompt or from the payer's own M-Pesa menu, newest first.">
          <MpesaPaymentsPanel token={token} />
        </Section>
        </>)}

        {tab === 'workspaces' && (
        <Section
          title="Workspaces"
          description="Open Subscription to change a plan or trial, Manage for name, domain, people, suspending or deleting."
          actions={(
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 cursor-pointer">
              Show deleted
              <Toggle checked={showDeleted} onChange={setShowDeleted} />
            </label>
          )}
        >
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <Input
                value={orgFilter.query ?? ''}
                onChange={(e) => setOrgFilter((f) => ({ ...f, query: e.target.value }))}
                placeholder="Search name, address, domain or admin email"
                className="w-full sm:w-80"
              />
              <select
                value={orgFilter.status}
                onChange={(e) => setOrgFilter((f) => ({ ...f, status: e.target.value as WorkspaceFilter['status'] }))}
                className="rounded-md border border-[hsl(var(--border))] bg-transparent px-2 py-2 text-sm"
                aria-label="Status"
              >
                <option value="all">Any status</option>
                {(Object.keys(STATUS_STYLES) as Organization['status'][]).map((st) => <option key={st} value={st}>{st.replace('_', ' ')}</option>)}
              </select>
              <select
                value={orgFilter.plan}
                onChange={(e) => setOrgFilter((f) => ({ ...f, plan: e.target.value as WorkspaceFilter['plan'] }))}
                className="rounded-md border border-[hsl(var(--border))] bg-transparent px-2 py-2 text-sm"
                aria-label="Plan"
              >
                <option value="all">Any plan</option>
                {PLAN_TIERS.map((tier) => <option key={tier} value={tier}>{tier}</option>)}
              </select>
              <select
                value={orgFilter.usage}
                onChange={(e) => setOrgFilter((f) => ({ ...f, usage: e.target.value as WorkspaceFilter['usage'] }))}
                className="rounded-md border border-[hsl(var(--border))] bg-transparent px-2 py-2 text-sm"
                aria-label="Usage"
              >
                <option value="all">Any usage</option>
                {(Object.keys(USAGE_LABEL) as (keyof typeof USAGE_LABEL)[]).map((u) => <option key={u} value={u}>{USAGE_LABEL[u]}</option>)}
              </select>
              <span className="text-sm text-gray-500 dark:text-gray-400">
                {shownOrganizations.length} of {organizations.length}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="text-left text-sm text-gray-500 dark:text-gray-400 border-b border-[hsl(var(--border))]">
                    <th className="py-3">Workspace</th>
                    <th className="py-3">Status</th>
                    <th className="py-3">Plan</th>
                    <th className="py-3 pr-3">Users</th>
                    <th className="py-3 pr-3">Shops</th>
                    <th className="py-3">Usage</th>
                    <th className="py-3">Created</th>
                    <th className="py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {shownOrganizations.map((org) => (
                    <tr key={org.id} className="border-b border-[hsl(var(--border))]">
                      <td className="py-4">
                        <div className="font-medium text-gray-900 dark:text-white">{org.name}</div>
                        <div className="text-xs text-gray-500 dark:text-gray-400">{org.slug}.{rootDomain}</div>
                        {org.customDomain && (
                          <div className="text-xs mt-0.5 flex items-center gap-1 text-gray-500 dark:text-gray-400">
                            <Globe className="h-3 w-3" />
                            {org.customDomain}
                            <span className={
                              org.customDomainStatus === 'verified' ? 'text-emerald-600'
                                : org.customDomainStatus === 'misconfigured' ? 'text-amber-600'
                                : 'text-gray-400'
                            }>
                              ({org.customDomainStatus ?? 'pending'})
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-4">
                        <Badge className={`text-xs px-2 py-0.5 ${STATUS_STYLES[org.status]}`}>
                          {org.status.replace('_', ' ')}
                        </Badge>
                        {org.planTier === 'legacy' && (
                          <Badge className="ml-1 text-xs px-2 py-0.5 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">exempt</Badge>
                        )}
                      </td>
                      <td className="py-4 pr-3"><PlanCell org={org} /></td>
                      <td className="py-4 pr-3 text-gray-600 dark:text-gray-300">{org.userCount}</td>
                      <td className="py-4 pr-3 text-gray-600 dark:text-gray-300">{org.shopCount}</td>
                      <td className="py-4 text-xs whitespace-nowrap">
                        <div className={`font-medium ${USAGE_STYLE[workspaceUsage(org)]}`}>{USAGE_LABEL[workspaceUsage(org)]}</div>
                        <div className="text-gray-500 dark:text-gray-400">{org.productCount ?? 0} products · {org.saleCount ?? 0} sales</div>
                        <div className="text-gray-500 dark:text-gray-400">Last sale {shortDate(org.lastSaleAt)} · seen {shortDate(org.lastSeenAt)}</div>
                      </td>
                      <td className="py-4 text-gray-500 dark:text-gray-400 text-sm">
                        {shortDate(org.createdAt)}
                        {org.adminEmails?.[0] && <div className="text-xs truncate max-w-[180px]" title={org.adminEmails.join(', ')}>{org.adminEmails[0]}</div>}
                      </td>
                      <td className="py-4">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => { setSubDialogOrg(org); setSubAssignPlanId(''); setSubExtraDays('14'); }}
                          >
                            Subscription
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => openManage(org)}>
                            <Settings2 className="h-4 w-4 mr-1" /> Manage
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!loading && shownOrganizations.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                        {organizations.length === 0 ? 'No workspaces yet.' : 'No workspace matches this search.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {showDeleted && (
              <div className="mt-6 border-t border-[hsl(var(--border))] pt-4">
                <h3 className="text-sm font-medium text-gray-900 dark:text-white mb-3">Deleted workspaces</h3>
                {deletedLoading ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
                ) : deletedOrgs.length === 0 ? (
                  <p className="text-sm text-gray-500 dark:text-gray-400">No deleted workspaces.</p>
                ) : (
                  <div className="space-y-2">
                    {deletedOrgs.map((org) => (
                      <div key={org.id} className="flex items-center justify-between gap-3 text-sm px-3 py-2 rounded-lg bg-gray-50 dark:bg-gray-800">
                        <div>
                          <span className="font-medium text-gray-900 dark:text-white">{org.name}</span>
                          <span className="text-gray-500 dark:text-gray-400 ml-2">{org.slug}</span>
                          {org.deletedAt && (
                            <span className="text-gray-400 ml-2">deleted {new Date(org.deletedAt).toLocaleDateString()}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button size="sm" variant="outline" disabled={orgBusyId === org.id} onClick={() => restoreOrg(org)}>
                            <RotateCcw className="h-4 w-4 mr-1" /> Restore
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-red-600 hover:text-red-700"
                            onClick={() => { setPurgeTarget(org); setPurgeConfirm(''); }}
                          >
                            <Trash2 className="h-4 w-4 mr-1" /> Delete permanently
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
        </Section>
        )}

        {tab === 'plans' && (<>
        <Section
          title="Plans"
          description="What workspaces can subscribe to. Prices can't change once a plan has Paystack codes; create a new plan instead."
          actions={(
            <Button size="sm" onClick={() => setPlanDialogOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> New plan
            </Button>
          )}
        >
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="text-left text-sm text-gray-500 dark:text-gray-400 border-b border-[hsl(var(--border))]">
                    <th className="py-3">Plan</th>
                    <th className="py-3">Monthly</th>
                    <th className="py-3">Annual</th>
                    <th className="py-3">Paystack</th>
                    <th className="py-3">Status</th>
                    <th className="py-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {plans.map((plan) => (
                    <tr key={plan.id} className="border-b border-[hsl(var(--border))]">
                      <td className="py-4">
                        <div className="font-medium text-gray-900 dark:text-white">{plan.name}</div>
                        {plan.description && <div className="text-xs text-gray-500 dark:text-gray-400">{plan.description}</div>}
                      </td>
                      <td className="py-4 text-gray-600 dark:text-gray-300">{formatKes(plan.monthlyPriceKobo)}</td>
                      <td className="py-4 text-gray-600 dark:text-gray-300">{formatKes(plan.annualPriceKobo)}</td>
                      <td className="py-4">
                        {plan.paystackMonthlyPlanCode && plan.paystackAnnualPlanCode ? (
                          <Badge className="text-xs px-2 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">synced</Badge>
                        ) : (
                          <Badge className="text-xs px-2 py-0.5 bg-amber-50 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">not configured</Badge>
                        )}
                      </td>
                      <td className="py-4">
                        <Badge className={`text-xs px-2 py-0.5 ${plan.isActive ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'}`}>
                          {plan.isActive ? 'active' : 'inactive'}
                        </Badge>
                      </td>
                      <td className="py-4">
                        <div className="flex items-center gap-2">
                          {!(plan.paystackMonthlyPlanCode && plan.paystackAnnualPlanCode) && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={planBusyId === plan.id}
                              onClick={() => syncPlanBilling(plan)}
                            >
                              Sync billing
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={planBusyId === plan.id}
                            onClick={() => (plan.isActive
                              ? setConfirmAsk({
                                title: `Deactivate ${plan.name}?`,
                                body: 'New customers can no longer choose this plan. Workspaces already on it keep it.',
                                action: 'Deactivate',
                                run: () => togglePlanActive(plan),
                              })
                              : togglePlanActive(plan))}
                          >
                            {plan.isActive ? 'Deactivate' : 'Activate'}
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => loadEntitlements(plan.id)}>
                            Entitlements
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!loading && plans.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
                        No plans yet — create one to let tenants subscribe.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
        </Section>

        {/* Entitlements matrix editor for the plan selected above */}
        {entitlementsPlanId && (
          <Section
            title={`What ${plans.find((p) => p.id === entitlementsPlanId)?.name ?? 'this plan'} includes`}
            description="Features switched on and the limits for every workspace on this plan. Leave a limit empty for unlimited."
            actions={(
              <Button size="sm" disabled={entitlementsSaving || entitlementsLoading} onClick={saveEntitlements}>
                {entitlementsSaving ? 'Saving…' : 'Save changes'}
              </Button>
            )}
          >
              {entitlementsLoading ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">Loading…</p>
              ) : (
                <div className="space-y-6">
                  <div>
                    <p className="text-sm font-medium text-gray-900 dark:text-white mb-2">Features</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {Object.values(FeatureCode).map((code) => {
                        const row = entitlementRows.find((r) => r.code === code);
                        const enabled = row?.enabled ?? false;
                        const isWired = (WIRED_FEATURE_CODES as readonly string[]).includes(code);
                        return (
                          <label key={code} className="flex items-center gap-2 text-sm px-2 py-1.5 rounded-md hover:bg-gray-50 dark:hover:bg-gray-800">
                            <input
                              type="checkbox"
                              checked={enabled}
                              onChange={(e) => updateEntitlementRow(code, { enabled: e.target.checked })}
                              className="rounded border-[hsl(var(--border))]"
                            />
                            <span className="text-gray-700 dark:text-gray-300">
                              {FEATURE_LABELS[code] || code}
                              {!isWired && <span className="text-gray-400"> (not yet built)</span>}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-gray-900 dark:text-white mb-2">Limits</p>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {Object.values(LimitCode).map((code) => {
                        const row = entitlementRows.find((r) => r.code === code);
                        const isWired = (WIRED_LIMIT_CODES as readonly string[]).includes(code);
                        return (
                          <div key={code}>
                            <Label className="text-xs">
                              {code.replace(/_/g, ' ')}
                              {!isWired && <span className="text-gray-400"> (not enforced)</span>}
                            </Label>
                            <Input
                              type="number"
                              min="0"
                              placeholder="Unlimited"
                              value={row?.limitValue ?? ''}
                              onChange={(e) => updateEntitlementRow(code, { limitValue: e.target.value ? Number(e.target.value) : null })}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
          </Section>
        )}
        </>)}
      </div>

      {/* Create Plan Dialog */}
      <Dialog open={planDialogOpen} onOpenChange={setPlanDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create plan</DialogTitle>
            <DialogDescription>Prices are in KES. Paystack plan codes are minted automatically if billing is configured.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreatePlan} className="space-y-4 mt-1">
            <div>
              <Label>Plan name *</Label>
              <Input value={newPlan.name} onChange={(e) => setNewPlan((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. Pro" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Tier *</Label>
                <select
                  className="w-full rounded-md border border-[hsl(var(--border))] bg-transparent px-3 py-2 text-sm"
                  value={newPlan.tier}
                  onChange={(e) => setNewPlan((p) => ({ ...p, tier: e.target.value as PlatformPlan['tier'] }))}
                >
                  <option value="starter">Starter</option>
                  <option value="business">Business</option>
                  <option value="pro">Professional</option>
                  <option value="enterprise">Enterprise</option>
                </select>
              </div>
              <div>
                <Label>Code</Label>
                <Input value={newPlan.code} onChange={(e) => setNewPlan((p) => ({ ...p, code: e.target.value.toUpperCase() }))} placeholder="e.g. PROFESSIONAL" />
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Input value={newPlan.description} onChange={(e) => setNewPlan((p) => ({ ...p, description: e.target.value }))} placeholder="Optional" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Monthly price (KES) *</Label>
                <Input type="number" min="0" step="0.01" value={newPlan.monthlyPriceKes} onChange={(e) => setNewPlan((p) => ({ ...p, monthlyPriceKes: e.target.value }))} placeholder="1500" />
              </div>
              <div>
                <Label>Annual price (KES) *</Label>
                <Input type="number" min="0" step="0.01" value={newPlan.annualPriceKes} onChange={(e) => setNewPlan((p) => ({ ...p, annualPriceKes: e.target.value }))} placeholder="15000" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Monthly price (USD, shown only)</Label>
                <Input type="number" min="0" step="0.01" value={newPlan.monthlyPriceUsd} onChange={(e) => setNewPlan((p) => ({ ...p, monthlyPriceUsd: e.target.value }))} placeholder="12" />
              </div>
              <div>
                <Label>Annual price (USD, shown only)</Label>
                <Input type="number" min="0" step="0.01" value={newPlan.annualPriceUsd} onChange={(e) => setNewPlan((p) => ({ ...p, annualPriceUsd: e.target.value }))} placeholder="120" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Max shops</Label>
                <Input type="number" min="0" value={newPlan.maxShops} onChange={(e) => setNewPlan((p) => ({ ...p, maxShops: e.target.value }))} placeholder="Unlimited" />
              </div>
              <div>
                <Label>Max users</Label>
                <Input type="number" min="0" value={newPlan.maxUsers} onChange={(e) => setNewPlan((p) => ({ ...p, maxUsers: e.target.value }))} placeholder="Unlimited" />
              </div>
            </div>
            <div className="flex gap-3 pt-1">
              <Button type="submit" className="flex-1" disabled={creatingPlan}>{creatingPlan ? 'Creating…' : 'Create plan'}</Button>
              <Button variant="outline" type="button" onClick={() => setPlanDialogOpen(false)}>Cancel</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Manage Subscription Dialog */}
      <Dialog open={Boolean(subDialogOrg)} onOpenChange={(open) => !open && setSubDialogOrg(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{subDialogOrg?.name}: subscription</DialogTitle>
            <DialogDescription>Assigning a plan or reactivating makes the subscription active straight away.</DialogDescription>
          </DialogHeader>
          <div className="space-y-5 mt-1">
            {subDialogOrg && (
              <div className="rounded-md bg-gray-50 dark:bg-gray-800 p-3">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-0.5">Now on</p>
                <PlanCell org={subDialogOrg} />
              </div>
            )}
            <div className="flex items-center justify-between gap-4 rounded-md border border-[hsl(var(--border))] p-3">
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-white">Exempt from billing</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {subDialogOrg?.planTier === 'legacy'
                    ? 'Never locked by an ended trial and no plan limits. Turning this off bills it again; if its trial has ended and it has no paid plan, it locks straight away.'
                    : 'Free use with no trial end and no plan limits, e.g. for your own or partner workspaces.'}
                </p>
              </div>
              <Toggle checked={subDialogOrg?.planTier === 'legacy'} onChange={(v) => toggleBillingExempt(v)} disabled={subBusy} />
            </div>
            <div>
              <Label>Assign plan</Label>
              <div className="flex gap-2 mt-1">
                <select
                  className="flex-1 rounded-md border border-[hsl(var(--border))] bg-transparent px-3 py-2 text-sm"
                  value={subAssignPlanId}
                  onChange={(e) => setSubAssignPlanId(e.target.value)}
                >
                  <option value="">Select a plan…</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <Button size="sm" disabled={!subAssignPlanId || subBusy} onClick={() => runSubscriptionAction('assignPlan')}>
                  Assign
                </Button>
              </div>
            </div>
            <div>
              <Label>Extend trial</Label>
              <div className="flex gap-2 mt-1">
                <Input type="number" min="1" value={subExtraDays} onChange={(e) => setSubExtraDays(e.target.value)} className="flex-1" />
                <Button size="sm" variant="outline" disabled={subBusy} onClick={() => runSubscriptionAction('extendTrial')}>
                  Add days
                </Button>
              </div>
            </div>
            <div className="flex gap-3">
              <Button
                variant="outline"
                className="flex-1 text-red-600 hover:text-red-700"
                disabled={subBusy}
                onClick={() => setConfirmAsk({
                  title: `Suspend ${subDialogOrg?.name}'s subscription?`,
                  body: 'The workspace becomes read-only until you reactivate it or they pay.',
                  action: 'Suspend subscription',
                  danger: true,
                  run: () => runSubscriptionAction('suspend'),
                })}
              >
                Suspend subscription
              </Button>
              <Button variant="outline" className="flex-1" disabled={subBusy} onClick={() => runSubscriptionAction('reactivate')}>
                Reactivate
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Manage Tenant Dialog */}
      <Dialog open={Boolean(manageOrg)} onOpenChange={(open) => !open && setManageOrg(null)}>
        <DialogContent className="max-w-2xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Manage {manageOrg?.name}</DialogTitle>
            <DialogDescription>
              {manageOrg?.slug}.{rootDomain}
            </DialogDescription>
          </DialogHeader>

          {manageOrg && (
            <div className="space-y-6 mt-1">
              {/* Display name */}
              <div>
                <Label htmlFor="manage-name">Display name</Label>
                <div className="flex gap-2 mt-1">
                  <Input
                    id="manage-name"
                    value={manageName}
                    onChange={(e) => setManageName(e.target.value)}
                    disabled={manageBusy}
                    className="flex-1"
                  />
                  <Button
                    size="sm"
                    disabled={manageBusy || manageName.trim() === manageOrg.name || manageName.trim().length < 2}
                    onClick={saveManageName}
                  >
                    Save
                  </Button>
                </div>
              </div>

              {/* Custom domain */}
              <div>
                <Label>Custom domain</Label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-2">
                  Serve this tenant on their own domain (e.g. <code>abcd.theirdomain.com</code>) instead of the
                  default subdomain. Only routes once DNS is verified.
                </p>
                <DomainManager
                  state={manageDomain}
                  loading={manageDomainLoading}
                  busy={manageBusy}
                  placeholder="abcd.theirdomain.com"
                  onAdd={addManageDomain}
                  onRefresh={refreshManageDomain}
                  onRemove={removeManageDomain}
                />
              </div>

              {/* Usage & quotas */}
              <div>
                <Label>Usage &amp; quotas</Label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-2">
                  This tenant&apos;s live usage against its plan. Override storage, products, or team-seat
                  quotas independently of the plan for this one tenant — e.g. a negotiated deal or a
                  temporary bump.
                </p>
                <TenantUsagePanel token={token} orgId={manageOrg.id} />
              </div>

              {/* People & logins */}
              <div>
                <Label>People &amp; logins</Label>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-2">
                  Every account in this workspace. Fix a mistyped email, confirm an address, issue a
                  temporary password, or cut off access — for customer support.
                </p>
                <TenantUsersPanel token={token} orgId={manageOrg.id} orgName={manageOrg.name} />
              </div>

              {/* Access */}
              {manageOrg.id !== DEFAULT_ORGANIZATION_ID && manageOrg.status !== 'cancelled' && (
                <div className="rounded-lg border border-[hsl(var(--border))] p-4">
                  <p className="text-sm font-medium text-gray-900 dark:text-white">
                    {manageOrg.status === 'suspended' ? 'Workspace suspended' : 'Suspend workspace'}
                  </p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-3">
                    {manageOrg.status === 'suspended'
                      ? 'Nobody in this workspace can sign in. Activate it to let them back in.'
                      : 'Blocks every sign-in to this workspace, on the web and the app, until you activate it again. Nothing is deleted.'}
                  </p>
                  {manageOrg.status === 'suspended' ? (
                    <Button size="sm" variant="outline" disabled={orgBusyId === manageOrg.id} onClick={() => updateOrgStatus(manageOrg, 'active')}>
                      <CheckCircle2 className="h-4 w-4 mr-1" /> Activate
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-red-600 hover:text-red-700"
                      disabled={orgBusyId === manageOrg.id}
                      onClick={() => setConfirmAsk({
                        title: `Suspend ${manageOrg.name}?`,
                        body: 'Everyone in this workspace is signed out and can\'t sign in until you activate it again.',
                        action: 'Suspend',
                        danger: true,
                        run: () => updateOrgStatus(manageOrg, 'suspended'),
                      })}
                    >
                      <XCircle className="h-4 w-4 mr-1" /> Suspend
                    </Button>
                  )}
                </div>
              )}

              {/* Danger zone */}
              {manageOrg.id !== DEFAULT_ORGANIZATION_ID && (
                <div className="rounded-lg border border-red-200 dark:border-red-900/50 p-4">
                  <p className="text-sm font-medium text-red-700 dark:text-red-400">Delete workspace</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-3">
                    Marks the workspace deleted, blocks all logins and releases its domain. Recoverable from
                    &ldquo;Show deleted&rdquo;. Permanent deletion is a separate step.
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-red-600 hover:text-red-700"
                    disabled={orgBusyId === manageOrg.id}
                    onClick={() => setConfirmAsk({
                      title: `Delete ${manageOrg.name}?`,
                      body: 'Blocks all sign-ins and releases its domain. You can restore it from "Show deleted".',
                      action: 'Delete workspace',
                      danger: true,
                      run: () => softDeleteOrg(manageOrg),
                    })}
                  >
                    <Trash2 className="h-4 w-4 mr-1" /> Delete workspace
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(confirmAsk)} onOpenChange={(open) => !open && !confirmBusy && setConfirmAsk(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmAsk?.title}</DialogTitle>
            <DialogDescription>{confirmAsk?.body}</DialogDescription>
          </DialogHeader>
          <div className="flex gap-3 pt-1">
            <Button
              className={`flex-1 ${confirmAsk?.danger ? 'bg-red-600 hover:bg-red-700 text-white' : ''}`}
              disabled={confirmBusy}
              onClick={runConfirmed}
            >
              {confirmBusy ? 'Working…' : confirmAsk?.action}
            </Button>
            <Button variant="outline" type="button" disabled={confirmBusy} onClick={() => setConfirmAsk(null)}>Cancel</Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Permanent-delete confirmation */}
      <Dialog open={Boolean(purgeTarget)} onOpenChange={(open) => !open && setPurgeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Permanently delete {purgeTarget?.name}?</DialogTitle>
            <DialogDescription>
              This erases every shop, product, sale, user and record for this tenant. It cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 mt-1">
            <Label htmlFor="purge-confirm">
              Type <span className="font-mono font-semibold">{purgeTarget?.slug}</span> to confirm
            </Label>
            <Input
              id="purge-confirm"
              value={purgeConfirm}
              onChange={(e) => setPurgeConfirm(e.target.value)}
              disabled={purgeBusy}
              autoComplete="off"
            />
            <div className="flex gap-3 pt-1">
              <Button
                className="flex-1 bg-red-600 hover:bg-red-700 text-white"
                disabled={purgeBusy || purgeConfirm.trim() !== purgeTarget?.slug}
                onClick={confirmPurge}
              >
                {purgeBusy ? 'Deleting…' : 'Permanently delete'}
              </Button>
              <Button variant="outline" type="button" onClick={() => setPurgeTarget(null)}>Cancel</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function PlatformAdminPage() {
  return (
    <PortalProtected requiredRole="super_admin" pageName="Platform Admin">
      <PlatformAdminConsole />
    </PortalProtected>
  );
}
