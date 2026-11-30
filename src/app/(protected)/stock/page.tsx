'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useHydratedAuth } from '@/lib/hooks';
import { usePortalStore } from '@/lib/store';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Globe, EyeOff, Search, Eye, ArrowRightLeft, MoreHorizontal, RefreshCw, Grid3x3, Trash2, X } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ShopStock, Product } from '@/lib/types';
import { formatMoneyMajor } from '@/lib/format';
import { optionsTitle } from '@/lib/business-types';
import { useBranding } from '@/lib/branding-context';
import StockViewModal from './stock-view-modal';
import StockTransferModal from './stock-transfer-modal';
import VariantMatrixModal from './variant-matrix-modal';
import * as stockApi from '@/lib/stockApi';
import PortalHeader from '@/components/portal/PortalHeader';
import { useTheme } from '@/lib/theme-context';
import BarcodeScanInput, { scanBeep } from '@/components/barcode-scan-input';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogContentText from '@mui/material/DialogContentText';
import DialogActions from '@mui/material/DialogActions';
import MuiButton from '@mui/material/Button';
import { businessDateKey } from '@/lib/business-time';

// Api row returned by /api/portal/stock (ShopStock with embedded Product and optional shopName)
type ApiShopStock = ShopStock & { Product?: Product; product?: Product; shopName?: string };

// Helper to normalize product embedding from API rows
const getProductFromRow = (row: ApiShopStock): Product | undefined => {
  return (row.product ?? row.Product) as Product | undefined;
};

/** An archived product (not available to restock) is kept out of the normal lists until it's brought back. */
const isArchivedRow = (row: ApiShopStock): boolean => Boolean(getProductFromRow(row)?.archivedAt);

/** Status badge for one stock row — 0 always reads as "out of stock", even if lowStockThreshold is also 0. */
function stockStatusBadge(quantity: number, lowStockThreshold: number, isDark: boolean, madeToOrder = false, archived = false): { label: string; className: string } {
  if (archived) {
    return { label: 'archived', className: isDark ? 'bg-gray-700 text-gray-300' : 'bg-gray-200 text-gray-700' };
  }
  // A restaurant menu item has no stock of its own — its ingredients do.
  if (madeToOrder) {
    return { label: 'made to order', className: isDark ? 'bg-sky-900 text-sky-300' : 'bg-sky-100 text-sky-800' };
  }
  if (quantity <= 0) {
    return { label: 'out of stock', className: isDark ? 'bg-red-900 text-red-300' : 'bg-red-100 text-red-800' };
  }
  if (quantity <= lowStockThreshold) {
    return { label: 'low', className: isDark ? 'bg-amber-900 text-amber-300' : 'bg-amber-100 text-amber-800' };
  }
  return { label: 'in stock', className: isDark ? 'bg-emerald-900 text-emerald-300' : 'bg-emerald-100 text-emerald-800' };
}

type ViewFormType = {
  name: string;
  sku: string;
  description: string;
  costPrice: string;
  sellingPrice: string;
  category: string;
  unit: string;
  kind: 'stock' | 'menu';
  sizes: string[];
  colors: string[];
  images: string[];
  quantity: number;
  lowStockThreshold: number;
};

function StockManagementContent() {
  const { token, user: authUser } = useHydratedAuth();
  const { branding } = useBranding();
  const cur = branding.currency;
  const { currentShop, _hasHydrated } = usePortalStore();
  const [mounted, setMounted] = useState(false);
  const [stocks, setStocks] = useState<ApiShopStock[]>([]);
  // Stocked products a menu item's recipe can use (restaurant mode).
  const ingredientOptions = useMemo(() => {
    const seen = new Map<string, { id: string; name: string; unit: string }>();
    for (const s of stocks) {
      const p = getProductFromRow(s);
      if (p?.id && p.kind !== 'menu' && !seen.has(p.id)) seen.set(p.id, { id: p.id, name: p.name, unit: p.unit ?? 'piece' });
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [stocks]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [shopName, setShopName] = useState('Stock Management');

  // New UI state
  const router = useRouter();
  const [isRestockModalOpen, setIsRestockModalOpen] = useState(false);
  const [restockStockId, setRestockStockId] = useState<string | null>(null);
  const [restockQuantity, setRestockQuantity] = useState<number | ''>('');
  const [restockUnitCost, setRestockUnitCost] = useState<string>('');
  const [restockCurrency, setRestockCurrency] = useState<string>(cur);
  const [activeCurrencies, setActiveCurrencies] = useState<string[]>([cur]);
  const [restocking, setRestocking] = useState(false);
  // View / Edit modal state
  const [isViewModalOpen, setIsViewModalOpen] = useState(false);
  const [selectedStock, setSelectedStock] = useState<ApiShopStock | null>(null);
  const [viewSaving, setViewSaving] = useState(false);
  const [viewDeleting, setViewDeleting] = useState(false);
  const [deleteStockTarget, setDeleteStockTarget] = useState<{ stockId: string; productId: string; name: string } | null>(null);
  // Transfer modal state
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [transferStock, setTransferStock] = useState<ApiShopStock | null>(null);
  // Size/colour breakdown modal state
  const [isVariantModalOpen, setIsVariantModalOpen] = useState(false);
  const [variantStock, setVariantStock] = useState<ApiShopStock | null>(null);
  // Tab state: 'current' = current shop only, 'all' = all shops
  const [activeTab, setActiveTab] = useState<'current' | 'all'>('current');
  const [allStocks, setAllStocks] = useState<ApiShopStock[]>([]);
  // Archived products live in their own view so they stop showing as "out of stock" for months.
  const [showArchived, setShowArchived] = useState(false);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  // "Show on website" only matters to a workspace with a website (or whose plan includes one).
  const [hasWebsite, setHasWebsite] = useState(false);
  const [loadingAll, setLoadingAll] = useState(false);
  // Bulk selection/delete (admins only — see isAdmin below). Keyed by Product.id,
  // not ShopStock.id: a bulk delete removes the PRODUCT from every shop (same
  // as the existing single-delete's admin path), and the "All Products" tab
  // can show the same product across several shop rows, which should count
  // and select as one.
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(new Set());
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  // Local editable form for the view modal (product + stock fields)
  const [viewForm, setViewForm] = useState<ViewFormType>({
    name: '',
    sku: '',
    description: '',
    costPrice: '',
    sellingPrice: '',
    category: '',
    unit: '',
    kind: 'stock',
    sizes: [] as string[],
    colors: [] as string[],
    images: [] as string[],
    quantity: 0,
    lowStockThreshold: 5,
  });

  useEffect(() => {
    setMounted(true);
  }, []);

  // Active currencies for the restock (purchase) cost picker.
  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        const res = await fetch('/api/currencies/active', { headers: { Authorization: `Bearer ${token}` } });
        const j = await res.json();
        if (j?.success && Array.isArray(j.data)) setActiveCurrencies(j.data.map((c: { code: string }) => c.code));
      } catch { /* keep default */ }
    })();
  }, [token]);

  useEffect(() => {
    if (!mounted || !token || !_hasHydrated) return;

    // New behavior: when we have currentShop, fetch stocks for that shop
    const fetchAllShopStocks = async () => {
      setLoading(true);
      try {
        // Use currentShop if available; otherwise fetch shops and use the first one
        let shopIdToUse = currentShop?.id ?? null;

        // If no currentShop, fetch available shops and use the first one
        if (!shopIdToUse) {
          console.debug('[StockPage] currentShop is null, fetching available shops');
          try {
            // Only shops this user may see (their own, for a shopkeeper).
            const shopsRes = await fetch('/api/portal/shops?scope=mine', { headers: { Authorization: `Bearer ${token}` } });
            if (shopsRes.ok) {
              const shopsJson = await shopsRes.json();
              if (shopsJson.success && Array.isArray(shopsJson.data) && shopsJson.data.length > 0) {
                const firstShop = shopsJson.data[0];
                shopIdToUse = firstShop.id;
                setShopName(firstShop.name ?? 'Stock Management');
                console.debug('[StockPage] using first available shop:', shopIdToUse);
              }
            }
          } catch (err) {
            console.warn('[StockPage] failed to fetch shops for fallback', err);
          }
        }

        if (!shopIdToUse) {
          setStocks([]);
          setShopName('Stock Management');
          setLoading(false);
          return;
        }

        console.debug('[StockPage] fetching stocks for shopId=', shopIdToUse);
        const response = await fetch(`/api/portal/stock?shopId=${shopIdToUse}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) {
          const txt = await response.text();
          console.warn('[StockPage] stocks fetch failed with status', response.status, txt);
          // A 403 names the shops they can use — show it rather than a generic failure.
          let message = 'Failed to load stock data';
          try { message = JSON.parse(txt).error || message; } catch { /* not JSON */ }
          toast.error(message);
          setStocks([]);
          setLoading(false);
          return;
        }
        const json = await response.json();
        if (json.success) {
          const enriched = (json.data || []).map((row: ApiShopStock) => ({ ...row, shopName: currentShop?.name }));
          // Normalize each row to ensure `product` exists (Supabase may embed as `Product`)
          const normalizedEnriched = enriched.map((r: ApiShopStock) => ({ ...r, product: r.Product ?? r.product }));
          setStocks(normalizedEnriched);
        } else {
          console.warn('[StockPage] stocks API returned success=false', json);
          toast.error(json.error || 'Failed to load stock data');
          setStocks([]);
        }
      } catch (error) {
        console.error('Failed to fetch stocks:', error);
        toast.error('Failed to load stock data');
        setStocks([]);
      } finally {
        setLoading(false);
      }
    };

    fetchAllShopStocks();
  }, [mounted, currentShop, token, authUser?.role, _hasHydrated]);

  // Fetch all stocks for the "All Products" tab — and also whenever the
  // GLOBAL shop selector itself is set to "All Shops" (currentShop === null),
  // regardless of which local tab is active: "Current Stock" then lists every
  // shop too, rather than quietly showing just the first one.
  useEffect(() => {
    if (!mounted || !token || !_hasHydrated) return;
    const isAdminRole = authUser?.role === 'admin' || authUser?.role === 'super_admin';
    if (activeTab !== 'all' && !(isAdminRole && !currentShop)) return;

    const fetchAllStocks = async () => {
      setLoadingAll(true);
      try {
        const response = await fetch('/api/portal/stock?all=true', { headers: { Authorization: `Bearer ${token}` } });
        if (!response.ok) {
          const txt = await response.text();
          console.warn('[StockPage] all stocks fetch failed with status', response.status, txt);
          toast.error('Failed to load all stock data');
          setAllStocks([]);
          return;
        }
        const json = await response.json();
        if (json.success) {
          const normalizedEnriched = (json.data || []).map((r: ApiShopStock) => ({ ...r, product: r.Product ?? r.product }));
          setAllStocks(normalizedEnriched);
        } else {
          console.warn('[StockPage] all stocks API returned success=false', json);
          toast.error(json.error || 'Failed to load all stock data');
          setAllStocks([]);
        }
      } catch (error) {
        console.error('Failed to fetch all stocks:', error);
        toast.error('Failed to load all stock data');
        setAllStocks([]);
      } finally {
        setLoadingAll(false);
      }
    };

    fetchAllStocks();
  }, [mounted, token, authUser?.role, _hasHydrated, activeTab, currentShop]);

  // A selection made on one tab shouldn't silently carry over (and confuse a
  // "N selected" count) once the visible rows change out from under it.
  useEffect(() => { setSelectedProductIds(new Set()); }, [activeTab]);

  // Deletion is admin-only (same rule as the mobile app's bulk delete) —
  // the single-item delete button stays visible to everyone and lets the
  // server enforce it, but bulk delete has no such per-row confirmation
  // step to lean on, so it's worth gating the controls themselves too.
  const isAdmin = authUser?.role === 'admin' || authUser?.role === 'super_admin';

  useEffect(() => {
    if (!token || !isAdmin) return;
    fetch('/api/portal/online-orders/status', { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((json) => setHasWebsite(Boolean(json?.success && json.data?.store)))
      .catch(() => { /* ignore */ });
  }, [token, isAdmin]);
  // Only admins can load every shop; anyone else without a shop picked sees
  // their first shop, labelled with its name.
  const showsEveryShop = activeTab === 'all' || (isAdmin && !currentShop);

  // Accurate, variant-aware stock value — the same source the Android app's
  // and the web Analytics page's own Inventory card already use (see
  // GET /api/portal/analytics/inventory). Admin-only (that route is), fetched
  // once and reused for both tabs below, rather than recomputed from a flat
  // `quantity × product.price` here, which silently ignored a variant cell's
  // own price override and — separately — was always scoped to the CURRENT
  // shop's `stocks`, never updating when switching to the "All Products" tab.
  const [inventoryValue, setInventoryValue] = useState<{ totalUnits: number; totalRetailValue: number; shops: Array<{ shopId: string; units: number; retailValue: number }> } | null>(null);
  useEffect(() => {
    if (!mounted || !_hasHydrated || !token || !isAdmin) return;
    (async () => {
      try {
        const res = await fetch('/api/portal/analytics/inventory', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        });
        const json = await res.json();
        if (res.ok && json.success) setInventoryValue(json.data);
      } catch (err) {
        console.error('Failed to fetch inventory value:', err);
      }
    })();
  }, [mounted, _hasHydrated, token, isAdmin]);

  // Derived metrics used by the new UI — scoped to whichever tab is active,
  // so switching to "All Products" actually changes these numbers instead of
  // silently staying locked to the current shop's own stock. Also switches to
  // the org-wide data whenever the GLOBAL shop selector is "All Shops"
  // (currentShop === null), even while sitting on the "Current Stock" tab.
  const metrics = useMemo(() => {
    const rows = (showsEveryShop ? allStocks : stocks).filter(s => !isArchivedRow(s));
    // Total UNITS in stock (not distinct products) — matches the Android
    // Analytics screen's own Inventory card ("Total items"). quantity is
    // already the correctly rolled-up total for a variant product (kept in
    // sync by a DB trigger), so this needs no per-cell awareness the way
    // stockValue below does.
    const totalItems = rows.reduce((sum, s: ShopStock & { product?: Product }) => sum + (Number(s.quantity) || 0), 0);
    const counted = rows.filter((s: ShopStock & { product?: Product }) => s.product?.kind !== 'menu'); // menu items carry no stock
    const lowStock = counted.filter((s: ShopStock & { product?: Product }) => s.quantity <= s.lowStockThreshold).length;
    const outOfStock = counted.filter((s: ShopStock & { product?: Product }) => s.quantity <= 0).length;

    let stockValue: number;
    if (inventoryValue) {
      stockValue = !showsEveryShop && currentShop
        ? (inventoryValue.shops.find(s => s.shopId === currentShop.id)?.retailValue ?? 0)
        : inventoryValue.totalRetailValue;
    } else {
      // Fallback for a non-admin (that endpoint is admin-only) or while it's
      // still loading — the same flat calculation as before, imprecise for a
      // variant product's own per-cell price but otherwise reasonable.
      stockValue = rows.reduce((sum, s: ShopStock & { product?: Product }) => {
        const price = Number(s.product?.price ?? 0);
        const qty = Number(s.quantity || 0);
        return sum + price * qty;
      }, 0);
    }

    return { totalItems, stockValue, lowStock, outOfStock };
  }, [stocks, allStocks, showsEveryShop, inventoryValue, currentShop]);

  const shownRows = showsEveryShop ? allStocks : stocks;
  const archivedCount = new Set(shownRows.filter(isArchivedRow).map(s => getProductFromRow(s)?.id)).size;
  const visibleStocks = shownRows.filter(s => isArchivedRow(s) === showArchived);
  const filteredStocks = visibleStocks.filter(stock =>
    (stock.product?.name || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
    (stock.product?.sku || '').toLowerCase().includes(searchQuery.toLowerCase())
  );
  // Every currently-visible product id, deduplicated — the "All Products" tab
  // can show the same product across several shop rows.
  const selectableProductIds = useMemo(
    () => Array.from(new Set(filteredStocks.map(s => getProductFromRow(s)?.id).filter((id): id is string => Boolean(id)))),
    [filteredStocks]
  );
  const allVisibleSelected = selectableProductIds.length > 0 && selectableProductIds.every(id => selectedProductIds.has(id));
  const someVisibleSelected = selectableProductIds.some(id => selectedProductIds.has(id));

  const toggleSelectAllVisible = () => {
    // Toggle, not a one-way "select all": once everything visible is already
    // selected, clicking it again clears the selection instead of just
    // reassigning the same set (which would look like it did nothing).
    setSelectedProductIds(allVisibleSelected ? new Set() : new Set(selectableProductIds));
  };
  const toggleOneSelected = (productId: string) => {
    setSelectedProductIds(prev => {
      const next = new Set(prev);
      if (next.has(productId)) next.delete(productId); else next.add(productId);
      return next;
    });
  };
  // Names for the confirmation dialog — looked up from whichever list (either
  // tab) actually has the row, since a selection can in principle span both.
  const selectedProductNames = useMemo(() => {
    const byId = new Map<string, string>();
    for (const s of [...stocks, ...allStocks]) {
      const p = getProductFromRow(s);
      if (p?.id && selectedProductIds.has(p.id) && !byId.has(p.id)) byId.set(p.id, p.name || 'Unknown product');
    }
    return Array.from(selectedProductIds).map(id => byId.get(id) || 'Unknown product');
  }, [selectedProductIds, stocks, allStocks]);

  const confirmBulkDeleteAction = async () => {
    setConfirmBulkDelete(false);
    setBulkDeleting(true);
    try {
      const ids = Array.from(selectedProductIds);
      const res = await stockApi.bulkDeleteProducts(token, ids);
      if (!res.ok || !res.json.success) {
        toast.error(res.json.error || 'Failed to delete products');
        return;
      }
      const removedIds = new Set<string>([...(res.json.data?.deleted ?? []), ...(res.json.data?.archived ?? [])]);
      setStocks(prev => prev.filter(s => !removedIds.has(getProductFromRow(s)?.id ?? '')));
      setAllStocks(prev => prev.filter(s => !removedIds.has(getProductFromRow(s)?.id ?? '')));
      setSelectedProductIds(new Set());
      toast.success(res.json.message || `${removedIds.size} removed`);
    } catch (err) {
      console.error('Bulk delete error', err);
      toast.error('Failed to delete products');
    } finally {
      setBulkDeleting(false);
    }
  };

  // Theme-aware classes for table and text
  const { theme } = useTheme();
  const tableBg = theme === 'dark' ? 'bg-gray-800' : 'bg-white';
  const textPrimary = theme === 'dark' ? 'text-white' : 'text-gray-900';
  const textSecondary = theme === 'dark' ? 'text-gray-300' : 'text-gray-600';
  const muted = theme === 'dark' ? 'text-gray-400' : 'text-gray-500';
  const tableBorder = theme === 'dark' ? 'border-gray-700' : 'border-gray-200';

  if (!mounted || loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className={`${muted}`}>Loading...</p>
        </div>
      </div>
    );
  }

  // For portal users, require a shop context
  if (authUser?.role === 'portal_user' && !currentShop) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <p className={`${muted}`}>Loading shop information...</p>
      </div>
    );
  }

  // View / Edit modal handlers
  // Scan-to-receive: a scan opens the item for restocking (or its size/colour matrix when the
  // code pins a variant). A code that matches nothing offers to create the product with the
  // barcode prefilled.
  const handleScan = async (code: string) => {
    if (!currentShop?.id || !token) {
      toast.error('Select a shop first');
      return;
    }
    try {
      const res = await fetch(
        `/api/portal/products/by-barcode?shopId=${encodeURIComponent(currentShop.id)}&code=${encodeURIComponent(code)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const json = await res.json();
      if (!json?.success) {
        scanBeep(false);
        toast.error(json?.error || 'Barcode lookup failed');
        return;
      }
      const hit = json.data as {
        found: boolean;
        product?: { name: string };
        shopStock?: { id: string; quantity: number } | null;
        variant?: { size: string; color: string } | null;
      };
      if (!hit.found || !hit.product) {
        scanBeep(false);
        toast.error(`No product found for "${code}"`, {
          action: { label: 'Add product', onClick: () => router.push(`/stock/add-new?barcode=${encodeURIComponent(code)}`) },
        });
        return;
      }
      const row = hit.shopStock ? stocks.find(s => s.id === hit.shopStock!.id) : undefined;
      if (!row) {
        scanBeep(false);
        toast.error(`${hit.product.name} isn't stocked in this shop yet`);
        return;
      }
      scanBeep(true);
      if (hit.variant) {
        setVariantStock(row);
        setIsVariantModalOpen(true);
      } else {
        setRestockStockId(row.id);
        setRestockQuantity(row.quantity);
        setIsRestockModalOpen(true);
      }
    } catch (err) {
      console.error('Barcode scan failed', err);
      scanBeep(false);
      toast.error('Barcode lookup failed');
    }
  };

  const openViewModal = (stock: ApiShopStock) => {
    const prod = getProductFromRow(stock) ?? null;
    setSelectedStock(stock);
    setViewForm({
      name: prod?.name ?? '',
      sku: prod?.sku ?? '',
      description: prod?.description ?? '',
      costPrice: prod?.costPrice != null ? String(prod.costPrice) : '',
      sellingPrice: prod?.price != null ? String(prod.price) : '',
      category: prod?.category ?? '',
      unit: prod?.unit ?? 'piece',
      kind: prod?.kind === 'menu' ? 'menu' : 'stock',
      sizes: prod?.sizes ?? [],
      colors: prod?.colors ?? [],
      images: prod?.images ?? [],
      quantity: stock.quantity ?? 0,
      lowStockThreshold: stock.lowStockThreshold ?? 5,
    });
    setIsViewModalOpen(true);
  };

  const closeViewModal = () => {
    setIsViewModalOpen(false);
    setSelectedStock(null);
  };

  const handleAddViewImage = (url: string) => setViewForm(prev => ({ ...prev, images: [...prev.images, url] }));
  const handleRemoveViewImage = (url: string) => setViewForm(prev => ({ ...prev, images: prev.images.filter(u => u !== url) }));

  // Handlers delegated to StockViewModal via props using helpers in src/lib/stockApi
  const handleSaveView = async (stockId: string, productPayload: Record<string, unknown>, stockPayload: Record<string, unknown>) => {
    setViewSaving(true);
    try {
      const prodRes = await stockApi.updateProduct(token, productPayload);
      if (!prodRes.ok || !prodRes.json.success) {
        toast.error(prodRes.json.error || 'Failed to update product');
      }

      const stockRes = await stockApi.updateStock(token, stockPayload);
      if (!stockRes.ok || !stockRes.json.success) {
        toast.error(stockRes.json.error || 'Failed to update stock');
        return false;
      }

      // Update local state with returned stock data if provided
      const updatedQty = stockRes.json.data?.quantity ?? (stockPayload.quantity as number);
      const applySavedRow = (rows: ApiShopStock[]) => rows.map(s => s.id === stockId ? ({
        ...s,
        quantity: updatedQty,
        lowStockThreshold: (stockPayload.lowStockThreshold as number) ?? s.lowStockThreshold,
        product: { ...(s.product ?? s.Product ?? {}), ...(productPayload as Partial<Product>) }
      } as ApiShopStock) : s);
      setStocks(applySavedRow);
      setAllStocks(applySavedRow);
      toast.success('Product & stock updated');
      return true;
    } catch (err) {
      console.error('Save view error', err);
      toast.error('Failed to save changes');
      return false;
    } finally {
      setViewSaving(false);
    }
  };

  const handleDeleteFromView = async (stockId: string, productId?: string) => {
    if (!productId) { toast.error('Product ID missing'); return false; }
    setDeleteStockTarget({ stockId, productId, name: productId });
    return false;
  };

  const confirmDeleteFromView = async () => {
    if (!deleteStockTarget) return;
    const { stockId, productId } = deleteStockTarget;
    setDeleteStockTarget(null);
    setViewDeleting(true);
    try {
      const delRes = await stockApi.deleteProduct(token, productId);
      if (!delRes.ok || !delRes.json.success) {
        toast.error(delRes.json.error || 'Failed to delete product');
        return false;
      }
      setStocks(prev => prev.filter(s => s.id !== stockId));
      setAllStocks(prev => prev.filter(s => getProductFromRow(s)?.id !== productId));
      toast.success(delRes.json.message || 'Product deleted');
      return true;
    } catch (err) {
      console.error('Delete error', err);
      toast.error('Failed to delete product');
      return false;
    } finally {
      setViewDeleting(false);
    }
  };

  /** Downloads the visible stock list as CSV (the Export button used to do nothing). */
  const exportStockCsv = () => {
    if (filteredStocks.length === 0) { toast.error('No stock to export'); return; }
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = filteredStocks.map(st => {
      const p = getProductFromRow(st) as (Product & { costPrice?: number | null; sku?: string; category?: string }) | undefined;
      return [p?.name ?? '', p?.sku ?? '', p?.category ?? '', st.shopName ?? shopName, st.quantity, st.lowStockThreshold, p?.price ?? '', p?.costPrice ?? ''];
    });
    const header = ['Product', 'SKU', 'Category', 'Shop', 'Quantity', 'Low-stock threshold', 'Selling price', 'Cost price'];
    const blob = new Blob([[header, ...rows].map(r => r.map(esc).join(',')).join('\n')], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stock-${businessDateKey()}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Archive / unarchive a product everywhere it's stocked; the server refuses while any shop still holds stock.
  const setArchived = async (row: ApiShopStock, archived: boolean) => {
    const product = getProductFromRow(row);
    if (!product?.id || !token) return;
    setArchivingId(product.id);
    try {
      const res = await fetch(`/api/portal/products/${product.id}/archive`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ archived }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        toast.error(json.error || 'Could not update the product');
        return;
      }
      const archivedAt: string | null = json.data?.archivedAt ?? null;
      // Every shop's copy of the item (same SKU) changes together.
      const changed = new Set<string>(json.data?.productIds ?? [product.id]);
      const patch = (rows: ApiShopStock[]) => rows.map(r => {
        const p = getProductFromRow(r);
        if (!p?.id || !changed.has(p.id)) return r;
        const next = { ...p, archivedAt };
        return { ...r, ...(r.product ? { product: next } : {}), ...(r.Product ? { Product: next } : {}) };
      });
      setStocks(patch);
      setAllStocks(patch);
      toast.success(json.message || (archived ? 'Product archived' : 'Product unarchived'));
    } catch {
      toast.error('Could not update the product');
    } finally {
      setArchivingId(null);
    }
  };

  // Keep a product off the website, or show it again; every shop's copy (same SKU) changes together.
  const setOnWebsite = async (row: ApiShopStock, shown: boolean) => {
    const product = getProductFromRow(row);
    if (!product?.id || !token) return;
    setArchivingId(product.id);
    try {
      const res = await fetch(`/api/portal/products/${product.id}/website`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ shown }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        toast.error(json.error || 'Could not update the product');
        return;
      }
      const changed = new Set<string>(json.data?.productIds ?? [product.id]);
      const patch = (rows: ApiShopStock[]) => rows.map(r => {
        const p = getProductFromRow(r);
        if (!p?.id || !changed.has(p.id)) return r;
        const next = { ...p, isHidden: !shown };
        return { ...r, ...(r.product ? { product: next } : {}), ...(r.Product ? { Product: next } : {}) };
      });
      setStocks(patch);
      setAllStocks(patch);
      toast.success(json.message || (shown ? 'Now shown on your website' : 'Hidden from your website'));
    } catch {
      toast.error('Could not update the product');
    } finally {
      setArchivingId(null);
    }
  };

  const websiteMenuItem = (row: ApiShopStock) => {
    if (!isAdmin || !hasWebsite) return null;
    const hidden = Boolean(getProductFromRow(row)?.isHidden);
    const busy = archivingId === getProductFromRow(row)?.id;
    return (
      <DropdownMenuItem disabled={busy} onClick={() => setOnWebsite(row, hidden)} className="cursor-pointer gap-2">
        {hidden ? <Globe className="h-4 w-4 text-gray-500" /> : <EyeOff className="h-4 w-4 text-gray-500" />}
        {hidden ? 'Show on website' : 'Hide from website'}
      </DropdownMenuItem>
    );
  };

  const archiveMenuItem = (row: ApiShopStock) => {
    if (!isAdmin) return null;
    const archived = isArchivedRow(row);
    const busy = archivingId === getProductFromRow(row)?.id;
    return (
      <DropdownMenuItem disabled={busy} onClick={() => setArchived(row, !archived)} className="cursor-pointer gap-2">
        {archived ? <ArchiveRestore className="h-4 w-4 text-gray-500" /> : <Archive className="h-4 w-4 text-gray-500" />}
        {archived ? 'Unarchive' : 'Archive'}
      </DropdownMenuItem>
    );
  };

  return (
    <div className="w-full bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-800">
      <PortalHeader
        backHref="/dashboard"
        title="Inventory Management"
        description="Manage stock levels and products across all outlets"
        breadcrumbs={[{ label: 'Portal', href: '/portal' }, { label: 'Stock' }]}
        actions={(
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            {isAdmin && (
              <Link href="/stock/deleted">
                <Button variant="outline" className="flex items-center gap-2">
                  <ArchiveRestore className="h-4 w-4" />
                  <span className="text-sm">Deleted Products</span>
                </Button>
              </Link>
            )}
            <Button variant="outline" onClick={exportStockCsv}>Export</Button>
            <Link href="/stock/add-new">
              <Button className="bg-[hsl(var(--primary))] text-white hover:brightness-90">+ Add Product</Button>
            </Link>
          </div>
        )}
      />

      <div className="px-4 sm:px-2 py-2 pb-4 w-full space-y-6">
        {/* Top metric cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <Card className="p-4">
            <CardContent>
              <p className="text-sm text-gray-500">Total Items</p>
              <h2 className="text-2xl font-bold">{metrics.totalItems.toLocaleString('en-KE')}</h2>
              <p className="text-xs text-gray-400">{showsEveryShop ? 'Units across all shops' : 'Units in this shop'}</p>
            </CardContent>
          </Card>

          <Card className="p-4">
            <CardContent>
              <p className="text-sm text-gray-500">Stock Value</p>
              <h2 className="text-2xl font-bold">{formatMoneyMajor(metrics.stockValue, cur)}</h2>
              <p className="text-xs text-gray-400">Total inventory value</p>
            </CardContent>
          </Card>

          <Card className="p-4">
            <CardContent>
              <p className="text-sm text-gray-500">Low Stock</p>
              <h2 className="text-2xl font-bold text-amber-600">{metrics.lowStock}</h2>
              <p className="text-xs text-gray-400">Items need attention</p>
            </CardContent>
          </Card>

          <Card className="p-4">
            <CardContent>
              <p className="text-sm text-gray-500">Out of Stock</p>
              <h2 className="text-2xl font-bold text-red-600">{metrics.outOfStock}</h2>
              <p className="text-xs text-gray-400">Urgent restocking needed</p>
            </CardContent>
          </Card>
        </div>
        {/* Current Stock Table area */}
        <div className={`${tableBg} p-4 rounded shadow-sm`}>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <Button
                variant={activeTab === 'current' ? 'default' : 'ghost'}
                onClick={() => { setActiveTab('current'); setSearchQuery(''); }}
                className="transition-colors"
              >
                Current Stock
              </Button>
              <Button
                variant={activeTab === 'all' ? 'default' : 'ghost'}
                onClick={() => { setActiveTab('all'); setSearchQuery(''); }}
                className="transition-colors"
              >
                All Products
              </Button>
              <Button
                variant={showArchived ? 'default' : 'ghost'}
                onClick={() => { setShowArchived(v => !v); setSelectedProductIds(new Set()); }}
                className="gap-1.5 transition-colors"
                title="Products that aren't available to restock for now"
              >
                <Archive className="h-4 w-4" />
                Archived ({archivedCount})
              </Button>
            </div>

            <div className="flex flex-wrap items-end gap-3">
              {currentShop?.id && (
                <div className="w-full sm:w-72">
                  <BarcodeScanInput label="Scan to receive" placeholder="Scan a barcode / SKU" onScan={handleScan} autoFocus={false} />
                </div>
              )}
              <div className="relative">
                <Search className={`absolute left-3 top-3 h-4 w-4 ${muted}`} />
                <Input placeholder="Search product or SKU" className="pl-10" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
              </div>
            </div>
          </div>

          {/* Bulk selection toolbar — admins only, appears once something is selected */}
          {isAdmin && selectedProductIds.size > 0 && (
            <div className="flex items-center justify-between mb-4 px-4 py-2.5 rounded-lg bg-purple-50 dark:bg-purple-900/20 border border-purple-200 dark:border-purple-800">
              <span className={`text-sm font-medium ${textPrimary}`}>{selectedProductIds.size} selected</span>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setSelectedProductIds(new Set())} className="gap-1.5">
                  <X className="h-3.5 w-3.5" />Clear
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setConfirmBulkDelete(true)}
                  disabled={bulkDeleting}
                  className="gap-1.5"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {bulkDeleting ? 'Deleting…' : 'Delete selected'}
                </Button>
              </div>
            </div>
          )}

          {/* Loading state for All Products tab */}
          {showsEveryShop && loadingAll && (
            <div className="flex justify-center py-10">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
            </div>
          )}

          {/* ── Mobile card grid (< md) ── */}
          {!(showsEveryShop && loadingAll) && (
          <>
          <div className="block md:hidden space-y-3">
            {isAdmin && filteredStocks.length > 0 && (
              // Deliberately NOT one clickable wrapper around the checkbox: MUI's
              // Checkbox already fires its own onChange on a direct tap, and a
              // wrapping onClick would fire too (bubbling), double-toggling it
              // back off on the same tap. The checkbox and the label text each
              // get their own, non-overlapping click target instead.
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <Checkbox
                  checked={allVisibleSelected}
                  indeterminate={!allVisibleSelected && someVisibleSelected}
                  size="small"
                  className="-ml-2"
                  onChange={toggleSelectAllVisible}
                />
                <button type="button" onClick={toggleSelectAllVisible} className={textSecondary}>
                  {allVisibleSelected ? 'Deselect all' : 'Select all'}
                </button>
              </div>
            )}
            {filteredStocks.length === 0 && (
              <div className={`text-center py-8 ${muted}`}>{visibleStocks.length === 0 ? (showArchived ? 'No archived products. Archive an out-of-stock product from its row menu (⋯).' : 'No stock items found') : 'No matching items'}</div>
            )}
            {filteredStocks.map((stock) => {
              const status = stockStatusBadge(stock.quantity, stock.lowStockThreshold, theme === 'dark', getProductFromRow(stock)?.kind === 'menu', isArchivedRow(stock));
              const productWithCost = stock.product as (Product & { costPrice?: number }) | undefined;
              const sellPrice = Number(productWithCost?.price ?? 0);
              // null = hidden for this role (server nulls it). Was `?? sellPrice`, which showed
              // staff the selling price labelled as "Cost".
              const costPrice = productWithCost?.costPrice != null ? Number(productWithCost.costPrice) : null;
              const cardProductId = getProductFromRow(stock)?.id;
              const cardSelected = Boolean(cardProductId && selectedProductIds.has(cardProductId));
              return (
                <div
                  key={stock.id}
                  className={`rounded-xl border ${tableBorder} p-4 flex flex-col gap-3 shadow-sm ${cardSelected ? (theme === 'dark' ? 'bg-purple-900/10 border-purple-700' : 'bg-purple-50 border-purple-300') : tableBg}`}
                >
                  {/* Header row */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2">
                      {isAdmin && (
                        <Checkbox
                          checked={cardSelected}
                          onChange={() => cardProductId && toggleOneSelected(cardProductId)}
                          disabled={!cardProductId}
                          size="small"
                          aria-label={`Select ${stock.product?.name || 'product'}`}
                          className="-ml-2 -mt-1"
                        />
                      )}
                      <div>
                        <p className={`font-semibold text-sm ${textPrimary}`}>{stock.product?.name || 'Unknown'}</p>
                        <p className={`text-xs ${muted}`}>{stock.shopName ?? shopName}</p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className={`whitespace-nowrap px-2 py-0.5 rounded-full text-xs font-medium ${status.className}`}>
                        {status.label}
                      </span>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" size="sm" variant="ghost" className="h-7 w-7 p-0" title="Actions">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44">
                          <DropdownMenuItem onClick={() => openViewModal(stock)} className="cursor-pointer gap-2">
                            <Eye className="h-4 w-4 text-gray-500" />View / Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => { setTransferStock(stock); setIsTransferModalOpen(true); }}
                            className="cursor-pointer gap-2 text-blue-600 focus:text-blue-600 dark:text-blue-400"
                          >
                            <ArrowRightLeft className="h-4 w-4" />Transfer Stock
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => { setVariantStock(stock); setIsVariantModalOpen(true); }}
                            className="cursor-pointer gap-2"
                          >
                            <Grid3x3 className="h-4 w-4 text-gray-500" />{optionsTitle(branding.option1Label, branding.option2Label) || 'Variant'} breakdown
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            onClick={() => { setRestockStockId(stock.id); setIsRestockModalOpen(true); setRestockQuantity(stock.quantity); }}
                            className="cursor-pointer gap-2"
                          >
                            <RefreshCw className="h-4 w-4 text-gray-500" />Restock
                          </DropdownMenuItem>
                          {websiteMenuItem(stock)}
                          {archiveMenuItem(stock)}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                  {/* Stats grid */}
                  <div className="grid grid-cols-2 gap-2 text-center">
                    <div className="rounded-lg bg-gray-50 dark:bg-gray-700/50 p-2">
                      <p className={`text-xs ${muted}`}>Stock</p>
                      <p className={`font-bold text-sm ${textPrimary}`}>{stock.quantity}</p>
                    </div>
                    <div className="rounded-lg bg-gray-50 dark:bg-gray-700/50 p-2">
                      <p className={`text-xs ${muted}`}>Min Level</p>
                      <p className={`font-bold text-sm ${textPrimary}`}>{stock.lowStockThreshold}</p>
                    </div>
                  </div>

                  {/* Prices */}
                  <div className={`flex justify-between text-xs ${textSecondary} border-t ${tableBorder} pt-2`}>
                    {costPrice != null ? <span>Cost: <span className="font-semibold">{formatMoneyMajor(costPrice, cur)}</span></span> : <span />}
                    <span>Sell: <span className="font-semibold">{formatMoneyMajor(sellPrice, cur)}</span></span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* ── Desktop table (≥ md) ── */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm">
              <thead className={`text-left text-xs ${muted} border-b ${tableBorder}`}>
                <tr>
                  {isAdmin && (
                    <th className="py-3 px-2 w-10">
                      <Checkbox
                        checked={allVisibleSelected}
                        indeterminate={!allVisibleSelected && someVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        size="small"
                        aria-label={allVisibleSelected ? 'Deselect all' : 'Select all'}
                      />
                    </th>
                  )}
                  <th className="py-3 px-4">Product</th>
                  <th className="py-3 px-4">Shop</th>
                  <th className="py-3 px-4 text-center">Current Stock</th>
                  <th className="py-3 px-4 text-center">Min Level</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4 text-center">Cost Price</th>
                  <th className="py-3 px-4 text-center">Selling Price</th>
                  <th className="py-3 px-4 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredStocks.map(stock => {
                  const status = stockStatusBadge(stock.quantity, stock.lowStockThreshold, theme === 'dark', getProductFromRow(stock)?.kind === 'menu', isArchivedRow(stock));
                  // price values are stored in major units (KES), no conversion needed
                  const productWithCost = stock.product as (Product & { costPrice?: number }) | undefined;
                  const sellPrice = Number(productWithCost?.price ?? 0);
                  // null = hidden for this role (server nulls it). Was `?? sellPrice`, which showed
              // staff the selling price labelled as "Cost".
              const costPrice = productWithCost?.costPrice != null ? Number(productWithCost.costPrice) : null;
                  const rowProductId = getProductFromRow(stock)?.id;

                  return (
                    <tr key={stock.id} className={`border-b ${tableBorder} ${rowProductId && selectedProductIds.has(rowProductId) ? (theme === 'dark' ? 'bg-purple-900/10' : 'bg-purple-50') : ''}`}>
                      {isAdmin && (
                        <td className="py-3 px-2">
                          <Checkbox
                            checked={Boolean(rowProductId && selectedProductIds.has(rowProductId))}
                            onChange={() => rowProductId && toggleOneSelected(rowProductId)}
                            disabled={!rowProductId}
                            size="small"
                            aria-label={`Select ${stock.product?.name || 'product'}`}
                          />
                        </td>
                      )}
                      <td className="py-3 px-4">
                        <div className={`font-medium ${textPrimary}`}>{stock.product?.name || 'Unknown'}</div>
                      </td>
                      <td className={`py-3 px-4 ${textSecondary}`}>{stock.shopName ?? shopName}</td>
                      <td className="py-3 px-4 text-center font-semibold">{stock.quantity}</td>
                      <td className="py-3 px-4 text-center">{stock.lowStockThreshold}</td>
                      <td className="py-3 px-4 text-center">
                        <span className={`whitespace-nowrap px-2 py-1 rounded-full text-xs ${status.className}`}>{status.label}</span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="font-semibold">{costPrice != null ? formatMoneyMajor(costPrice, cur) : '—'}</div>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="font-semibold">{formatMoneyMajor(sellPrice, cur)}</div>
                      </td>
                        <td className="py-3 px-4 text-center">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button type="button" size="sm" variant="ghost" className="h-8 w-8 p-0" title="Actions">
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuItem onClick={() => openViewModal(stock)} className="cursor-pointer gap-2">
                                <Eye className="h-4 w-4 text-gray-500" />
                                View / Edit
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => { setTransferStock(stock); setIsTransferModalOpen(true); }}
                                className="cursor-pointer gap-2 text-blue-600 focus:text-blue-600 dark:text-blue-400"
                              >
                                <ArrowRightLeft className="h-4 w-4" />
                                Transfer Stock
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onClick={() => { setVariantStock(stock); setIsVariantModalOpen(true); }}
                                className="cursor-pointer gap-2"
                              >
                                <Grid3x3 className="h-4 w-4 text-gray-500" />
                                Size / colour breakdown
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onClick={() => { setRestockStockId(stock.id); setIsRestockModalOpen(true); setRestockQuantity(stock.quantity); }}
                                className="cursor-pointer gap-2"
                              >
                                <RefreshCw className="h-4 w-4 text-gray-500" />
                                Restock
                              </DropdownMenuItem>
                              {websiteMenuItem(stock)}
                          {archiveMenuItem(stock)}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {filteredStocks.length === 0 && (
              <div className={`text-center py-8 ${muted}`}>{visibleStocks.length === 0 ? (showArchived ? 'No archived products. Archive an out-of-stock product from its row menu (⋯).' : 'No stock items found') : 'No matching items'}</div>
            )}
          </div>{/* end desktop table wrapper */}
          </>
          )}{/* end loadingAll guard */}
        </div>
      </div>

      {/* Restock Modal */}
      {isRestockModalOpen && restockStockId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
          <div className="bg-white dark:bg-gray-900 rounded-lg w-full max-w-md p-6">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">Restock Item</h3>
              <Button variant="ghost" onClick={() => { setIsRestockModalOpen(false); setRestockStockId(null); setRestockQuantity(''); setRestockUnitCost(''); }}>Close</Button>
            </div>
            <div className="mt-4">
              <label className={`block text-sm ${textSecondary}`}>Quantity to set</label>
              <Input type="number" min={0} step="any" value={restockQuantity} onChange={(e) => setRestockQuantity(e.target.value === '' ? '' : Number(e.target.value))} placeholder="Enter new stock quantity" />

              <label className={`block text-sm mt-3 ${textSecondary}`}>Purchase unit cost (optional)</label>
              <div className="flex items-center gap-2">
                <Input type="number" step="0.01" value={restockUnitCost} onChange={(e) => setRestockUnitCost(e.target.value)} placeholder="Cost per unit" className="flex-1" />
                {activeCurrencies.length > 1 && (
                  <select
                    value={restockCurrency}
                    onChange={(e) => setRestockCurrency(e.target.value)}
                    className="rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 px-2 py-2 text-sm"
                  >
                    {activeCurrencies.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                )}
              </div>
              <p className={`text-xs mt-1 ${textSecondary}`}>Recorded as the purchase cost when increasing stock.</p>

              <div className="flex items-center justify-end gap-3 mt-4">
                <Button variant="outline" onClick={() => { setIsRestockModalOpen(false); setRestockStockId(null); setRestockQuantity(''); setRestockUnitCost(''); }}>Cancel</Button>
                <Button onClick={async () => {
                  if (restockQuantity === '' || restockQuantity < 0) { toast.error('Enter a valid quantity'); return; }
                  setRestocking(true);
                  try {
                    const res = await fetch('/api/portal/stock', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ stockId: restockStockId, quantity: restockQuantity, unitCost: restockUnitCost ? Number(restockUnitCost) : undefined, currency: restockCurrency }) });
                    const json = await res.json();
                    if (!res.ok || !json.success) { toast.error(json.error || 'Failed to restock'); setRestocking(false); return; }
                    // update local stocks
                    setStocks(prev => prev.map(s => s.id === restockStockId ? { ...s, quantity: json.data.quantity } : s));
                    setAllStocks(prev => prev.map(s => s.id === restockStockId ? { ...s, quantity: json.data.quantity } : s));
                    toast.success('Stock updated');
                    setIsRestockModalOpen(false);
                    setRestockStockId(null);
                    setRestockQuantity(''); setRestockUnitCost('');
                  } catch (err) {
                    console.error('Restock error', err);
                    toast.error('Failed to restock');
                  } finally {
                    setRestocking(false);
                  }
                }} className="bg-[hsl(var(--primary))] text-white" disabled={restocking}>{restocking ? 'Saving...' : 'Save'}</Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* View / Edit Modal */}
      {isViewModalOpen && selectedStock && (
        <StockViewModal
          stock={selectedStock}
          open={isViewModalOpen}
          onClose={() => { if (!viewSaving && !viewDeleting) closeViewModal(); }}
          token={token}
          ingredientOptions={ingredientOptions}
          viewForm={viewForm}
          setViewForm={setViewForm}
          onImageAdd={handleAddViewImage}
          onImageRemove={handleRemoveViewImage}
          onSave={handleSaveView}
          onDelete={handleDeleteFromView}
          saving={viewSaving}
          deleting={viewDeleting}
        />
      )}

      {/* Delete Product Confirmation Modal */}
      <Dialog open={Boolean(deleteStockTarget)} onClose={() => !viewDeleting && setDeleteStockTarget(null)} maxWidth="xs" fullWidth PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
        <DialogTitle sx={{ fontWeight: 700 }}>🗑️ Delete Product</DialogTitle>
        <DialogContent>
          <DialogContentText>Are you sure you want to delete this product? This will remove it from the selected shop and cannot be undone.</DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <MuiButton onClick={() => setDeleteStockTarget(null)} variant="outlined" size="small" disabled={viewDeleting}>Cancel</MuiButton>
          <MuiButton onClick={() => void confirmDeleteFromView()} variant="contained" size="small" disabled={viewDeleting} sx={{ bgcolor: '#ef4444', '&:hover': { bgcolor: '#dc2626' } }}>{viewDeleting ? 'Deleting…' : 'Delete'}</MuiButton>
        </DialogActions>
      </Dialog>

      {/* Bulk Delete Confirmation Modal */}
      <Dialog open={confirmBulkDelete} onClose={() => !bulkDeleting && setConfirmBulkDelete(false)} maxWidth="xs" fullWidth PaperProps={{ sx: { borderRadius: 3, p: 1 } }}>
        <DialogTitle sx={{ fontWeight: 700 }}>
          🗑️ {selectedProductIds.size === 1 ? 'Delete this product?' : `Delete ${selectedProductIds.size} products?`}
        </DialogTitle>
        <DialogContent>
          <ul className="list-disc pl-5 text-sm space-y-0.5 mb-2">
            {selectedProductNames.slice(0, 5).map((name, i) => <li key={i} className="truncate">{name}</li>)}
          </ul>
          {selectedProductNames.length > 5 && (
            <p className={`text-xs ${muted} mb-2`}>…and {selectedProductNames.length - 5} more</p>
          )}
          <DialogContentText>
            This removes {selectedProductIds.size === 1 ? 'it' : 'them'} from every shop, along with the stock counts.
            A workspace admin can bring {selectedProductIds.size === 1 ? 'it' : 'them'} back with stock and history from Deleted Products.
            To hide a product you can’t restock for now, archive it instead.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2, gap: 1 }}>
          <MuiButton onClick={() => setConfirmBulkDelete(false)} variant="outlined" size="small" disabled={bulkDeleting}>Cancel</MuiButton>
          <MuiButton onClick={() => void confirmBulkDeleteAction()} variant="contained" size="small" disabled={bulkDeleting} sx={{ bgcolor: '#ef4444', '&:hover': { bgcolor: '#dc2626' } }}>{bulkDeleting ? 'Deleting…' : 'Delete'}</MuiButton>
        </DialogActions>
      </Dialog>

      {/* Stock Transfer Modal */}
      <StockTransferModal
        open={isTransferModalOpen}
        stock={transferStock}
        currentShopId={transferStock?.shopId ?? currentShop?.id ?? ''}
        token={token}
        onClose={() => { setIsTransferModalOpen(false); setTransferStock(null); }}
        onTransferred={(stockId, newQty) => {
          setStocks(prev => prev.map(s => s.id === stockId ? { ...s, quantity: newQty } : s));
          setAllStocks(prev => prev.map(s => s.id === stockId ? { ...s, quantity: newQty } : s));
        }}
      />

      {/* Size / colour breakdown modal */}
      {isVariantModalOpen && variantStock && (
        <VariantMatrixModal
          open={isVariantModalOpen}
          stock={variantStock}
          token={token}
          onClose={() => { setIsVariantModalOpen(false); setVariantStock(null); }}
          onSaved={(stockId, newTotal) => {
            setStocks(prev => prev.map(s => s.id === stockId ? { ...s, quantity: newTotal } : s));
            setAllStocks(prev => prev.map(s => s.id === stockId ? { ...s, quantity: newTotal } : s));
          }}
        />
      )}
    </div>
  );
}

export default function StockManagementPage() {
  return <StockManagementContent />;
}
