import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  LogOut,
  Plus,
  Printer,
  Receipt as ReceiptIcon,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { CrescentLogo3D } from '../components/CrescentLogo3D';
import { EarlyAccessDeliveryManager } from '../components/EarlyAccessDeliveryManager';
import { ReceiptModal } from '../components/ReceiptModal';
import {
  createEmptySizeGuideTemplate,
  SizeGuideEditor,
} from '../components/SizeGuideEditor';
import { WaitlistManager } from '../components/WaitlistManager';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest, formatMoney, formatOrderStatusLabel } from '../lib/api';
import {
  DEFAULT_LAUNCH_TIMEZONE,
  DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES,
  formatCasablancaDateTime,
  getScheduledDeliveryEpochMs,
  getTargetEpochMs,
} from '../lib/countdown';
import { auth, googleAuthProvider } from '../lib/firebase';
import { upsertAdminOrderTracking } from '../lib/orderTracking';
import { downloadOrderReceiptPdf } from '../lib/receiptPdf';
import { findCollectionPreset, slugifyCollection } from '../lib/seo';
import type {
  AdminCategorySummary,
  AdminShippingZone,
  EarlyAccessSubscriber,
  Order,
  OrderStatus,
  Product,
  SizeGuideRow,
  StoreSettings,
} from '../types/crescent';

type AdminTab =
  | 'products'
  | 'orders'
  | 'shipping'
  | 'subscribers'
  | 'waitlist'
  | 'website'
  | 'settings';
type OrderFilterTab =
  | 'all'
  | 'awaiting_verification'
  | 'pending'
  | 'confirmed'
  | 'declined'
  | 'shipped'
  | 'delivered'
  | 'paid'
  | 'failed';

interface ShippingZoneDraft {
  enabled: boolean;
  internalCostInput: string;
  costCurrency: string;
  carrierName: string;
  deliveryEstimate: string;
  dutiesIncluded: boolean;
  supportedCountriesInput: string;
  notes: string;
}

interface OrderShippingDraft {
  internalCostInput: string;
  carrier: string;
  trackingNumber: string;
}

interface ProductDraft {
  id?: string;
  name: string;
  category: string;
  price: string;
  compare_at_price: string;
  show_compare_at_price: boolean;
  currency: string;
  description: string;
  sizesInput: string;
  size_guide: SizeGuideRow[];
  front_image_url: string;
  back_image_url: string;
  published: boolean;
  sold_out: boolean;
  sort_order: number;
}

const EMPTY_DRAFT: ProductDraft = {
  name: '',
  category: 'Apparel',
  price: '',
  compare_at_price: '',
  show_compare_at_price: false,
  currency: 'MAD',
  description: '',
  sizesInput: 'S, M, L, XL',
  size_guide: createEmptySizeGuideTemplate(),
  front_image_url: '',
  back_image_url: '',
  published: true,
  sold_out: false,
  sort_order: 0,
};

function toDateTimeLocalValue(iso: string | undefined): string {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})/.exec((iso || '').trim());
  return match ? match[1] : '';
}

function fromDateTimeLocalValue(val: string): string {
  const trimmed = val.trim();
  if (!trimmed) return '';
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed) ? `${trimmed}:00` : trimmed;
}

export const AdminDashboardPage: React.FC = () => {
  const {
    ownerToken,
    ownerEmail,
    updateOwnerSession,
    logoutOwner,
    navigate,
    refreshConfig,
    refreshProducts,
    paymentMethods,
  } = useCrescent();

  const [activeTab, setActiveTab] = useState<AdminTab>('products');
  const [orderFilter, setOrderFilter] = useState<OrderFilterTab>('all');
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [subscribers, setSubscribers] = useState<EarlyAccessSubscriber[]>([]);
  const [settingsForm, setSettingsForm] = useState<StoreSettings | null>(null);

  const [draft, setDraft] = useState<ProductDraft>(EMPTY_DRAFT);
  const [showProductForm, setShowProductForm] = useState(false);
  const [uploadingField, setUploadingField] = useState<'front' | 'back' | 'og' | null>(null);
  const [subSearch, setSubSearch] = useState('');
  const [storeAccessPassword, setStoreAccessPassword] = useState('');
  const [showStorePassword, setShowStorePassword] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState(ownerEmail || '');
  const [currentAdminPasscode, setCurrentAdminPasscode] = useState('');
  const [newAdminPasscode, setNewAdminPasscode] = useState('');
  const [updatingPasscode, setUpdatingPasscode] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => auth.currentUser);
  const [syncingFirestore, setSyncingFirestore] = useState(false);
  const [trackingNotes, setTrackingNotes] = useState<Record<string, string>>({});
  const [shippingZones, setShippingZones] = useState<AdminShippingZone[]>([]);
  const [zoneDrafts, setZoneDrafts] = useState<Record<string, ShippingZoneDraft>>({});
  const [savingZoneId, setSavingZoneId] = useState<string | null>(null);
  const [orderShippingDrafts, setOrderShippingDrafts] = useState<Record<string, OrderShippingDraft>>({});
  const [savingOrderShippingId, setSavingOrderShippingId] = useState<string | null>(null);
  const [verifyingOrderId, setVerifyingOrderId] = useState<string | null>(null);
  const [cogsByProductId, setCogsByProductId] = useState<Record<string, string>>({});
  const [targetMarginPct, setTargetMarginPct] = useState<string>('60');
  const [applyingPriceProductId, setApplyingPriceProductId] = useState<string | null>(null);
  const [categoriesList, setCategoriesList] = useState<AdminCategorySummary[]>([]);
  const [togglingCategorySlug, setTogglingCategorySlug] = useState<string | null>(null);
  const [savingFreeShipping, setSavingFreeShipping] = useState(false);
  const [savingLockControl, setSavingLockControl] = useState<'store_lock' | 'password_section' | 'stay_updated_section' | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);

  const handleGenerateStorePassword = () => {
    const prefixes = ['DROP', 'ARMOR', 'ARCHIVE', 'SHADOW', 'VIP', 'CLUB', 'CULTURE', 'CASABLANCA'];
    const prefix = prefixes[Math.floor(Math.random() * prefixes.length)];
    const num = Math.floor(10 + Math.random() * 90);
    setStoreAccessPassword(`CRESCENT-${prefix}-${num}`);
    setShowStorePassword(true);
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
    });
    return () => unsub();
  }, []);

  const isFirestoreAdminConnected = Boolean(
    firebaseUser?.email?.toLowerCase() === 'zaynmikey44@gmail.com' && firebaseUser.emailVerified
  );

  const loadAll = useCallback(async () => {
    if (!ownerToken) return;
    try {
      const [prodRes, catRes, ordRes, subRes, setRes, meRes, shipRes] = await Promise.all([
        apiRequest<{ products: Product[] }>('/api/admin/products', { token: ownerToken }),
        apiRequest<{ categories: AdminCategorySummary[] }>('/api/admin/categories', { token: ownerToken }),
        apiRequest<{ orders: Order[] }>('/api/admin/orders', { token: ownerToken }),
        apiRequest<{ subscribers: EarlyAccessSubscriber[] }>('/api/admin/subscribers', { token: ownerToken }),
        apiRequest<{ settings: StoreSettings; deliverable_password?: string }>('/api/admin/settings', { token: ownerToken }),
        apiRequest<{ user?: { email?: string } }>('/api/admin/me', { token: ownerToken }),
        apiRequest<{ zones: AdminShippingZone[] }>('/api/admin/shipping-zones', { token: ownerToken }),
      ]);
      setProducts(prodRes.products || []);
      setCategoriesList(catRes.categories || []);
      const loadedOrders = ordRes.orders || [];
      setOrders(loadedOrders);
      setOrderShippingDrafts(() => {
        const next: Record<string, OrderShippingDraft> = {};
        for (const o of loadedOrders) {
          next[o.id] = {
            internalCostInput:
              o.internal_shipping_cost !== null && o.internal_shipping_cost !== undefined
                ? String(o.internal_shipping_cost)
                : '',
            carrier: o.shipping_carrier || '',
            trackingNumber: o.tracking_number || '',
          };
        }
        return next;
      });
      setSubscribers(subRes.subscribers || []);
      setSettingsForm(setRes.settings);
      if (setRes.deliverable_password) {
        setStoreAccessPassword(setRes.deliverable_password);
      }
      const loadedZones = shipRes.zones || [];
      setShippingZones(loadedZones);
      setZoneDrafts(() => {
        const next: Record<string, ShippingZoneDraft> = {};
        for (const z of loadedZones) {
          next[z.id] = {
            enabled: z.enabled,
            internalCostInput:
              z.internal_cost !== null && z.internal_cost !== undefined ? String(z.internal_cost) : '',
            costCurrency: z.cost_currency || 'MAD',
            carrierName: z.carrier_name || '',
            deliveryEstimate: z.delivery_estimate || '',
            dutiesIncluded: z.duties_included,
            supportedCountriesInput: z.supported_countries.join(', '),
            notes: z.notes || '',
          };
        }
        return next;
      });
      if (meRes.user?.email) {
        setNewAdminEmail((prev) => prev || meRes.user?.email || '');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load dashboard data.');
    }
  }, [ownerToken]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const notify = (msg: string) => {
    setErrorMsg(null);
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 3000);
  };

  const handleImageFileChange = async (field: 'front' | 'back', file: File | undefined) => {
    if (!file || !ownerToken) return;
    setUploadingField(field);
    setErrorMsg(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });

      const res = await apiRequest<{ url: string }>('/api/admin/upload', {
        method: 'POST',
        token: ownerToken,
        body: { dataUrl },
      });

      setDraft((prev) =>
        field === 'front' ? { ...prev, front_image_url: res.url } : { ...prev, back_image_url: res.url }
      );
      notify(`${field === 'front' ? 'Front' : 'Back'} image uploaded.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Image upload failed.');
    } finally {
      setUploadingField(null);
    }
  };

  const handleOgImageUpload = async (file: File | undefined) => {
    if (!file || !ownerToken) return;
    setUploadingField('og');
    setErrorMsg(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });

      const res = await apiRequest<{ url: string }>('/api/admin/upload', {
        method: 'POST',
        token: ownerToken,
        body: { dataUrl },
      });

      setSettingsForm((prev) => (prev ? { ...prev, og_image_url: res.url } : prev));
      notify('OG sharing image uploaded. Click Save Changes to publish to index.html.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'OG image upload failed.');
    } finally {
      setUploadingField(null);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken) return;
    setBusy(true);
    setErrorMsg(null);

    const parsedSizes = draft.sizesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const parsedCompareAtRaw = draft.compare_at_price.trim();
    const parsedCompareAt =
      parsedCompareAtRaw === '' ? null : Number(parsedCompareAtRaw);
    if (
      parsedCompareAt !== null &&
      (!Number.isFinite(parsedCompareAt) || parsedCompareAt < 0)
    ) {
      setBusy(false);
      setErrorMsg('Original / previous price must be a valid non-negative number.');
      return;
    }

    const payload = {
      name: draft.name,
      category: draft.category || 'Apparel',
      price: Number(draft.price),
      compare_at_price: parsedCompareAt,
      show_compare_at_price: Boolean(
        draft.show_compare_at_price &&
          parsedCompareAt !== null &&
          parsedCompareAt > Number(draft.price)
      ),
      currency: draft.currency || 'MAD',
      description: draft.description,
      sizes: parsedSizes.length > 0 ? parsedSizes : ['OS'],
      size_guide: draft.size_guide
        .filter((row) => row.size.trim())
        .map((row) => ({
          size: row.size.trim(),
          chest: row.chest.trim(),
          length: row.length.trim(),
          shoulder: row.shoulder.trim(),
          sleeve: row.sleeve.trim(),
        })),
      front_image_url: draft.front_image_url,
      back_image_url: draft.back_image_url,
      published: draft.published,
      sold_out: draft.sold_out,
      sort_order: Number(draft.sort_order) || 0,
    };

    try {
      if (draft.id) {
        await apiRequest(`/api/admin/products/${draft.id}`, {
          method: 'PUT',
          token: ownerToken,
          body: payload,
        });
        notify('Product updated.');
      } else {
        await apiRequest('/api/admin/products', {
          method: 'POST',
          token: ownerToken,
          body: payload,
        });
        notify('Product added.');
      }
      setDraft(EMPTY_DRAFT);
      setShowProductForm(false);
      await loadAll();
      await refreshProducts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save product.');
    } finally {
      setBusy(false);
    }
  };

  const handleEditProduct = (p: Product) => {
    setDraft({
      id: p.id,
      name: p.name,
      category: p.category,
      price: String(p.price),
      compare_at_price:
        p.compare_at_price !== null && p.compare_at_price !== undefined
          ? String(p.compare_at_price)
          : '',
      show_compare_at_price: Boolean(p.show_compare_at_price),
      currency: p.currency,
      description: p.description,
      sizesInput: p.sizes.join(', '),
      size_guide:
        Array.isArray(p.size_guide) && p.size_guide.length > 0
          ? p.size_guide.map((r) => ({ ...r }))
          : createEmptySizeGuideTemplate(p.sizes),
      front_image_url: p.front_image_url,
      back_image_url: p.back_image_url,
      published: p.published,
      sold_out: p.sold_out,
      sort_order: p.sort_order,
    });
    setShowProductForm(true);
  };

  const handleQuickUpdateProduct = async (id: string, patch: Partial<Product>) => {
    if (!ownerToken) return;
    try {
      await apiRequest(`/api/admin/products/${id}`, {
        method: 'PUT',
        token: ownerToken,
        body: patch,
      });
      await loadAll();
      await refreshProducts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Update failed.');
    }
  };

  const handleReorderProduct = async (index: number, dir: -1 | 1) => {
    const targetIdx = index + dir;
    if (targetIdx < 0 || targetIdx >= products.length || !ownerToken) return;
    const current = products[index];
    const swap = products[targetIdx];
    try {
      await Promise.all([
        apiRequest(`/api/admin/products/${current.id}`, {
          method: 'PUT',
          token: ownerToken,
          body: { sort_order: targetIdx },
        }),
        apiRequest(`/api/admin/products/${swap.id}`, {
          method: 'PUT',
          token: ownerToken,
          body: { sort_order: index },
        }),
      ]);
      await loadAll();
      await refreshProducts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reorder failed.');
    }
  };

  const handleDeleteProduct = async (id: string) => {
    if (!ownerToken) return;
    try {
      await apiRequest(`/api/admin/products/${id}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      notify('Product deleted.');
      await loadAll();
      await refreshProducts();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const hiddenCategorySlugs = useMemo(
    () => new Set(categoriesList.filter((c) => !c.visible).map((c) => c.slug)),
    [categoriesList]
  );

  const resolveCategorySlug = useCallback((raw: string): string => {
    const preset = findCollectionPreset(raw);
    if (preset) return preset.slug;
    return slugifyCollection(raw) || 'apparel';
  }, []);

  const handleToggleCategoryVisibility = async (cat: AdminCategorySummary) => {
    if (!ownerToken) return;
    setTogglingCategorySlug(cat.slug);
    setErrorMsg(null);
    const nextVisible = !cat.visible;
    try {
      await apiRequest(`/api/admin/categories/${encodeURIComponent(cat.slug)}/visibility`, {
        method: 'PUT',
        token: ownerToken,
        body: { visible: nextVisible, name: cat.name },
      });
      setCategoriesList((prev) =>
        prev.map((c) => (c.slug === cat.slug ? { ...c, visible: nextVisible } : c))
      );
      await Promise.all([refreshConfig(), refreshProducts()]);
      notify(
        nextVisible
          ? `Category "${cat.name}" is now visible on the public website.`
          : `Category "${cat.name}" is hidden from the public website. All ${cat.product_count} product(s) remain saved here.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update category visibility.');
    } finally {
      setTogglingCategorySlug(null);
    }
  };

  const buildCombinedTrackingNote = (ord: Order, customNote?: string) => {
    const parts: string[] = [];
    if (ord.shipping_carrier) parts.push(`Carrier: ${ord.shipping_carrier}`);
    if (ord.tracking_number) parts.push(`Tracking #: ${ord.tracking_number}`);
    if (customNote?.trim()) parts.push(customNote.trim());
    return parts.join(' · ').slice(0, 240);
  };

  const handleOrderStatusChange = async (orderId: string, order_status: OrderStatus) => {
    if (!ownerToken) return;
    try {
      const res = await apiRequest<{ order?: Order }>(`/api/admin/orders/${orderId}`, {
        method: 'PATCH',
        token: ownerToken,
        body: { order_status },
      });
      const updatedOrder = res.order || orders.find((o) => o.id === orderId);
      if (updatedOrder?.customer_id && isFirestoreAdminConnected) {
        try {
          await upsertAdminOrderTracking({
            orderId: updatedOrder.id,
            orderNumber: updatedOrder.order_number,
            customerId: updatedOrder.customer_id,
            customerName: updatedOrder.customer_name,
            customerEmail: updatedOrder.customer_email,
            customerPhone: updatedOrder.customer_phone,
            shippingAddress: updatedOrder.shipping_address,
            shippingCity: updatedOrder.shipping_city,
            shippingCountry: updatedOrder.shipping_country,
            transactionRef:
              updatedOrder.nardopay_tran_ref ||
              updatedOrder.paytabs_tran_ref ||
              updatedOrder.nardopay_link_id ||
              '',
            subtotal: updatedOrder.subtotal,
            total: updatedOrder.total,
            currency: updatedOrder.currency,
            orderStatus: order_status,
            paymentStatus: updatedOrder.payment_status,
            trackingNote: buildCombinedTrackingNote(updatedOrder, trackingNotes[updatedOrder.id]),
            items: updatedOrder.items,
          });
          notify('Order status updated and synced to Firestore.');
        } catch (fsErr) {
          console.error('Firestore order tracking sync error:', fsErr);
          notify('Order status updated (Firestore sync skipped).');
        }
      } else {
        notify('Order status updated.');
      }
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update order.');
    }
  };

  const handleConfirmWhatsAppPayment = async (order: Order) => {
    if (!ownerToken) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order?: Order }>(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: {
          payment_status: 'paid',
          order_status:
            order.order_status === 'processing' || order.order_status === 'awaiting_verification'
              ? 'confirmed'
              : order.order_status,
        },
      });
      const updatedOrder = res.order || order;
      if (updatedOrder.customer_id && isFirestoreAdminConnected) {
        try {
          await upsertAdminOrderTracking({
            orderId: updatedOrder.id,
            orderNumber: updatedOrder.order_number,
            customerId: updatedOrder.customer_id,
            customerName: updatedOrder.customer_name,
            customerEmail: updatedOrder.customer_email,
            customerPhone: updatedOrder.customer_phone,
            shippingAddress: updatedOrder.shipping_address,
            shippingCity: updatedOrder.shipping_city,
            shippingCountry: updatedOrder.shipping_country,
            transactionRef:
              updatedOrder.nardopay_tran_ref || `WA-${updatedOrder.order_number}`,
            subtotal: updatedOrder.subtotal,
            total: updatedOrder.total,
            currency: updatedOrder.currency,
            orderStatus: updatedOrder.order_status,
            paymentStatus: 'paid',
            trackingNote: buildCombinedTrackingNote(updatedOrder, trackingNotes[updatedOrder.id]),
            items: updatedOrder.items,
          });
        } catch (fsErr) {
          console.error('Firestore WhatsApp payment sync error:', fsErr);
        }
      }
      notify(`WhatsApp payment confirmed for ${order.order_number}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to confirm WhatsApp payment.');
    }
  };

  const handleVerifyWhatsAppOrder = async (order: Order, recalculate = false) => {
    if (!ownerToken) return;
    setVerifyingOrderId(order.id);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order?: Order }>(`/api/admin/orders/${order.id}/verify-whatsapp`, {
        method: 'POST',
        token: ownerToken,
        body: {
          action: recalculate ? 'recalculate_and_confirm' : 'confirm_order',
          mark_paid: false,
        },
      });
      const updatedOrder = res.order || order;
      if (updatedOrder.customer_id && isFirestoreAdminConnected) {
        try {
          await upsertAdminOrderTracking({
            orderId: updatedOrder.id,
            orderNumber: updatedOrder.order_number,
            customerId: updatedOrder.customer_id,
            customerName: updatedOrder.customer_name,
            customerEmail: updatedOrder.customer_email,
            customerPhone: updatedOrder.customer_phone,
            shippingAddress: updatedOrder.shipping_address,
            shippingCity: updatedOrder.shipping_city,
            shippingCountry: updatedOrder.shipping_country,
            transactionRef: updatedOrder.nardopay_tran_ref || '',
            subtotal: updatedOrder.subtotal,
            total: updatedOrder.total,
            currency: updatedOrder.currency,
            orderStatus: updatedOrder.order_status,
            paymentStatus: updatedOrder.payment_status,
            trackingNote: buildCombinedTrackingNote(updatedOrder, trackingNotes[updatedOrder.id]),
            items: updatedOrder.items,
          });
        } catch (fsErr) {
          console.error('Firestore WhatsApp verify sync error:', fsErr);
        }
      }
      notify(
        recalculate
          ? `Recalculated live DB prices and confirmed order ${order.order_number}.`
          : `Verified DB pricing and confirmed order ${order.order_number}.`
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to verify WhatsApp order pricing.');
    } finally {
      setVerifyingOrderId(null);
    }
  };

  const handleSaveOrderShipping = async (order: Order) => {
    if (!ownerToken) return;
    const draftState = orderShippingDrafts[order.id];
    if (!draftState) return;
    const costRaw = draftState.internalCostInput.trim();
    const parsedCost = costRaw === '' ? null : Number(costRaw);
    if (parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setErrorMsg('Internal shipping cost must be a valid non-negative number.');
      return;
    }

    setSavingOrderShippingId(order.id);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order?: Order }>(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: {
          internal_shipping_cost: parsedCost,
          shipping_carrier: draftState.carrier.trim(),
          tracking_number: draftState.trackingNumber.trim(),
        },
      });
      const updatedOrder = res.order || order;
      if (updatedOrder.customer_id && isFirestoreAdminConnected) {
        try {
          await upsertAdminOrderTracking({
            orderId: updatedOrder.id,
            orderNumber: updatedOrder.order_number,
            customerId: updatedOrder.customer_id,
            customerName: updatedOrder.customer_name,
            customerEmail: updatedOrder.customer_email,
            customerPhone: updatedOrder.customer_phone,
            shippingAddress: updatedOrder.shipping_address,
            shippingCity: updatedOrder.shipping_city,
            shippingCountry: updatedOrder.shipping_country,
            transactionRef:
              updatedOrder.nardopay_tran_ref ||
              updatedOrder.paytabs_tran_ref ||
              updatedOrder.nardopay_link_id ||
              '',
            subtotal: updatedOrder.subtotal,
            total: updatedOrder.total,
            currency: updatedOrder.currency,
            orderStatus: updatedOrder.order_status,
            paymentStatus: updatedOrder.payment_status,
            trackingNote: buildCombinedTrackingNote(updatedOrder, trackingNotes[updatedOrder.id]),
            items: updatedOrder.items,
          });
        } catch (fsErr) {
          console.error('Firestore shipment tracking sync error:', fsErr);
        }
      }
      notify(`Saved shipping & tracking for ${order.order_number}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update shipping details.');
    } finally {
      setSavingOrderShippingId(null);
    }
  };

  const handleSaveShippingZone = async (zoneId: string) => {
    if (!ownerToken) return;
    const zd = zoneDrafts[zoneId];
    if (!zd) return;
    const costTrim = zd.internalCostInput.trim();
    const parsedCost = costTrim === '' ? null : Number(costTrim);
    if (parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setErrorMsg('Zone internal shipping cost must be a valid non-negative number.');
      return;
    }

    setSavingZoneId(zoneId);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/admin/shipping-zones/${zoneId}`, {
        method: 'PUT',
        token: ownerToken,
        body: {
          enabled: zd.enabled,
          internal_cost: parsedCost,
          cost_currency: zd.costCurrency.trim().toUpperCase() || 'MAD',
          carrier_name: zd.carrierName.trim(),
          delivery_estimate: zd.deliveryEstimate.trim(),
          duties_included: zd.dutiesIncluded,
          supported_countries: zd.supportedCountriesInput
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          notes: zd.notes.trim(),
        },
      });
      await refreshConfig();
      await loadAll();
      notify('Shipping zone configuration saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save shipping zone.');
    } finally {
      setSavingZoneId(null);
    }
  };

  const handleApplyRecommendedPrice = async (product: Product, recommendedPrice: number) => {
    if (!ownerToken) return;
    const rounded = Math.round(recommendedPrice * 100) / 100;
    if (!Number.isFinite(rounded) || rounded <= 0) return;

    setApplyingPriceProductId(product.id);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/admin/products/${product.id}`, {
        method: 'PUT',
        token: ownerToken,
        body: { price: rounded },
      });
      await loadAll();
      await refreshProducts();
      notify(`Updated ${product.name} price to ${formatMoney(rounded, product.currency)}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply recommended price.');
    } finally {
      setApplyingPriceProductId(null);
    }
  };

  const handleConnectFirestoreAdmin = async () => {
    setErrorMsg(null);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      if (cred.user.email?.toLowerCase() !== 'zaynmikey44@gmail.com') {
        setErrorMsg('Sign in with zaynmikey44@gmail.com to authorize Firestore order tracking updates.');
        return;
      }
      notify('Google admin session connected for live Firestore order tracking.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to connect Google session.');
    }
  };

  const handleSyncAllOrdersToFirestore = async () => {
    if (!isFirestoreAdminConnected) {
      await handleConnectFirestoreAdmin();
      return;
    }
    const customerOrdersToSync = orders.filter((o) => Boolean(o.customer_id));
    if (customerOrdersToSync.length === 0) {
      notify('No customer-linked orders to sync.');
      return;
    }
    setSyncingFirestore(true);
    setErrorMsg(null);
    try {
      for (const ord of customerOrdersToSync) {
        await upsertAdminOrderTracking({
          orderId: ord.id,
          orderNumber: ord.order_number,
          customerId: ord.customer_id!,
          customerName: ord.customer_name,
          customerEmail: ord.customer_email,
          customerPhone: ord.customer_phone,
          shippingAddress: ord.shipping_address,
          shippingCity: ord.shipping_city,
          shippingCountry: ord.shipping_country,
          transactionRef:
            ord.nardopay_tran_ref || ord.paytabs_tran_ref || ord.nardopay_link_id || '',
          subtotal: ord.subtotal,
          total: ord.total,
          currency: ord.currency,
          orderStatus: ord.order_status,
          paymentStatus: ord.payment_status,
          trackingNote: trackingNotes[ord.id] || '',
          items: ord.items,
        });
      }
      notify(`Synced ${customerOrdersToSync.length} order(s) to Firestore tracking.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Firestore tracking sync failed.');
    } finally {
      setSyncingFirestore(false);
    }
  };

  const handleDeleteSubscriber = async (id: string) => {
    if (!ownerToken) return;
    try {
      await apiRequest(`/api/admin/subscribers/${id}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      notify('Subscriber removed.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove subscriber.');
    }
  };

  const handleExportSubscribersCsv = () => {
    const header = 'Country Code,Phone Number,Full Phone,Subscribed At\n';
    const rows = subscribers
      .map((s) => `"${s.country_code}","${s.phone_number}","${s.full_phone}","${s.created_at}"`)
      .join('\n');
    const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `crescent-early-access-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyNumbers = async () => {
    const text = subscribers.map((s) => s.full_phone).join('\n');
    await navigator.clipboard.writeText(text);
    notify(`Copied ${subscribers.length} phone numbers.`);
  };

  const handleCopyInviteTemplate = async () => {
    const passText = storeAccessPassword.trim() || '[YOUR EARLY ACCESS PASSWORD]';
    const msg = `CRESCENT PRIVATE DROP ACCESS IS LIVE.\nEnter the storefront here: ${window.location.origin}/\nPassword: ${passText}`;
    await navigator.clipboard.writeText(msg);
    notify('Copied SMS / WhatsApp invite template.');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken || !settingsForm) return;
    setBusy(true);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: {
          early_access_enabled: settingsForm.early_access_enabled,
          show_countdown: settingsForm.show_countdown,
          show_store_password_box: settingsForm.show_store_password_box !== false,
          show_stay_updated_section: settingsForm.show_stay_updated_section !== false,
          launch_date_iso: settingsForm.launch_date_iso,
          launch_timezone: (settingsForm.launch_timezone || '').trim() || DEFAULT_LAUNCH_TIMEZONE,
          password_delivery_offset_minutes: Math.max(
            0,
            Math.min(
              1_000_000,
              Math.round(
                Number(
                  settingsForm.password_delivery_offset_minutes ??
                    DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES
                )
              )
            )
          ),
          auto_password_delivery_enabled:
            settingsForm.auto_password_delivery_enabled !== false,
          store_visible: settingsForm.store_visible,
          allow_prelaunch_preview: settingsForm.allow_prelaunch_preview,
          store_password_enabled: settingsForm.store_password_enabled,
          store_access_password: storeAccessPassword.trim() || undefined,
          currency: settingsForm.currency,
          brand_tagline: settingsForm.brand_tagline,
          announcement_text: settingsForm.announcement_text,
          site_title: settingsForm.site_title,
          site_description: settingsForm.site_description,
          og_image_url: settingsForm.og_image_url,
          header_location_label: settingsForm.header_location_label,
          homepage_cta_label: settingsForm.homepage_cta_label,
          footer_about_text: settingsForm.footer_about_text,
          instagram_handle: settingsForm.instagram_handle,
          instagram_url: settingsForm.instagram_url,
          early_access_badge: settingsForm.early_access_badge,
          early_access_heading: settingsForm.early_access_heading,
          early_access_message: settingsForm.early_access_message,
          early_access_cta_label: settingsForm.early_access_cta_label,
          whatsapp_ordering_enabled: settingsForm.whatsapp_ordering_enabled,
          whatsapp_number: settingsForm.whatsapp_number,
          free_shipping_enabled: settingsForm.free_shipping_enabled,
          free_shipping_label: settingsForm.free_shipping_label,
          shipping_fee: Math.max(0, Number(settingsForm.shipping_fee || 0)),
        },
      });
      await refreshConfig();
      await loadAll();
      setStoreAccessPassword('');
      notify('Website, SEO & store settings saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveFreeShippingSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken || !settingsForm) return;
    const cleanedFee = Number(settingsForm.shipping_fee || 0);
    if (!Number.isFinite(cleanedFee) || cleanedFee < 0) {
      setErrorMsg('Shipping fee must be 0 or higher.');
      return;
    }
    setSavingFreeShipping(true);
    setErrorMsg(null);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: {
          free_shipping_enabled: settingsForm.free_shipping_enabled,
          free_shipping_label: (settingsForm.free_shipping_label || '').trim() || 'Free Shipping',
          shipping_fee: Math.round(cleanedFee * 100) / 100,
        },
      });
      await refreshConfig();
      await loadAll();
      notify(
        settingsForm.free_shipping_enabled
          ? `Free Shipping enabled (${(settingsForm.free_shipping_label || '').trim() || 'Free Shipping'}).`
          : 'Free Shipping hidden across the customer storefront.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save Free Shipping settings.');
    } finally {
      setSavingFreeShipping(false);
    }
  };

  const handleSetStoreLock = async (nextLocked: boolean) => {
    if (!ownerToken || !settingsForm) return;
    setSavingLockControl('store_lock');
    setErrorMsg(null);
    try {
      const patch: Record<string, boolean> = {
        early_access_enabled: nextLocked,
      };
      if (!nextLocked && settingsForm.store_password_enabled) {
        patch.store_password_enabled = false;
      }
      const res = await apiRequest<{ settings: StoreSettings }>('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: patch,
      });
      if (res.settings) {
        setSettingsForm(res.settings);
      } else {
        setSettingsForm((prev) =>
          prev
            ? {
                ...prev,
                early_access_enabled: nextLocked,
                store_password_enabled: nextLocked ? prev.store_password_enabled : false,
              }
            : prev
        );
      }
      await refreshConfig();
      notify(
        nextLocked
          ? 'Store Lock is ON — public storefront is now closed behind Early Access.'
          : 'Store Lock is OFF — public storefront is now open.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update Store Lock.');
    } finally {
      setSavingLockControl(null);
    }
  };

  const handleSetPasswordSectionVisibility = async (nextShow: boolean) => {
    if (!ownerToken || !settingsForm) return;
    setSavingLockControl('password_section');
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ settings: StoreSettings }>('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: {
          show_store_password_box: nextShow,
        },
      });
      if (res.settings) {
        setSettingsForm(res.settings);
      } else {
        setSettingsForm((prev) =>
          prev ? { ...prev, show_store_password_box: nextShow } : prev
        );
      }
      await refreshConfig();
      notify(
        nextShow
          ? 'Show Password Section set to SHOW — "Enter Store Password" is visible on Early Access.'
          : 'Show Password Section set to HIDE — password input is hidden without changing Store Lock or password delivery.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to update password section visibility.'
      );
    } finally {
      setSavingLockControl(null);
    }
  };

  const handleSetStayUpdatedVisibility = async (nextShow: boolean) => {
    if (!ownerToken || !settingsForm) return;
    setSavingLockControl('stay_updated_section');
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ settings: StoreSettings }>('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: {
          show_stay_updated_section: nextShow,
        },
      });
      if (res.settings) {
        setSettingsForm(res.settings);
      } else {
        setSettingsForm((prev) =>
          prev ? { ...prev, show_stay_updated_section: nextShow } : prev
        );
      }
      await refreshConfig();
      notify(
        nextShow
          ? 'Show "Stay Updated" Section set to SHOW — visible to visitors.'
          : 'Show "Stay Updated" Section set to HIDE — hidden from visitors without affecting your waitlist.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Unable to update "Stay Updated" section visibility.'
      );
    } finally {
      setSavingLockControl(null);
    }
  };

  const handleChangeAdminPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken) return;
    const trimmedEmail = newAdminEmail.trim();
    if (!trimmedEmail && !newAdminPasscode) {
      setErrorMsg('Enter an updated email or a new password.');
      return;
    }
    if (newAdminPasscode && newAdminPasscode.length < 8) {
      setErrorMsg('New owner password must be at least 8 characters.');
      return;
    }
    setUpdatingPasscode(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ updated: boolean; email?: string; token?: string }>(
        '/api/admin/change-passcode',
        {
          method: 'POST',
          token: ownerToken,
          body: {
            currentPasscode: currentAdminPasscode,
            newEmail: trimmedEmail || undefined,
            newPasscode: newAdminPasscode || undefined,
          },
        }
      );
      if (res.token && res.email) {
        updateOwnerSession(res.token, res.email);
      }
      if (res.email) setNewAdminEmail(res.email);
      setCurrentAdminPasscode('');
      setNewAdminPasscode('');
      notify('Owner credentials updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update owner credentials.');
    } finally {
      setUpdatingPasscode(false);
    }
  };

  const filteredSubscribers = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    if (!q) return subscribers;
    return subscribers.filter((s) => s.full_phone.toLowerCase().includes(q));
  }, [subscribers, subSearch]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const orderCounts = useMemo(
    () => ({
      all: orders.length,
      awaiting_verification: orders.filter((o) => o.order_status === 'awaiting_verification').length,
      pending: orders.filter(
        (o) =>
          o.payment_status === 'pending' &&
          o.order_status !== 'declined' &&
          o.order_status !== 'cancelled'
      ).length,
      confirmed: orders.filter((o) => o.order_status === 'confirmed').length,
      declined: orders.filter((o) => o.order_status === 'declined').length,
      shipped: orders.filter((o) => o.order_status === 'shipped').length,
      delivered: orders.filter((o) => o.order_status === 'delivered').length,
      paid: orders.filter((o) => o.payment_status === 'paid').length,
      failed: orders.filter((o) => o.payment_status === 'failed').length,
    }),
    [orders]
  );

  const filteredOrders = useMemo(() => {
    if (orderFilter === 'all') return orders;
    if (orderFilter === 'pending') {
      return orders.filter(
        (o) =>
          o.payment_status === 'pending' &&
          o.order_status !== 'declined' &&
          o.order_status !== 'cancelled'
      );
    }
    if (
      orderFilter === 'awaiting_verification' ||
      orderFilter === 'confirmed' ||
      orderFilter === 'declined' ||
      orderFilter === 'shipped' ||
      orderFilter === 'delivered'
    ) {
      return orders.filter((o) => o.order_status === orderFilter);
    }
    return orders.filter((o) => o.payment_status === orderFilter);
  }, [orders, orderFilter]);

  return (
    <div className="relative min-h-screen bg-black text-white">
      <AtmosphericCanvas intensity="subtle" />

      {/* Admin Top Header */}
      <header className="relative z-20 border-b border-white/10 bg-black/90 px-4 py-4 sm:px-8 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-5">
            <button type="button" onClick={() => navigate('/')} aria-label="CRESCENT Homepage">
              <CrescentLogo3D size="sm" interactive={false} />
            </button>
            <div className="hidden sm:block border-l border-white/15 pl-5">
              <p className="text-[11px] tracking-[0.18em] uppercase text-neutral-400">Owner Dashboard</p>
              <p className="font-mono text-xs text-white">{ownerEmail || 'CRESCENT Studio'}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => navigate('/owner')}
              className="min-h-[40px] border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
            >
              Owner App
            </button>
            <button
              type="button"
              onClick={() => navigate('/store')}
              className="min-h-[40px] border border-white/20 px-4 py-2 text-xs tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              View Storefront
            </button>
            <button
              type="button"
              onClick={logoutOwner}
              className="inline-flex min-h-[40px] items-center gap-2 border border-white/20 px-4 py-2 text-xs tracking-[0.14em] uppercase text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-7xl px-4 py-8 sm:px-8">
        {/* Metrics Overview */}
        <div className="mb-8 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div className="border border-[#B85C62]/25 bg-[#080808] p-4">
            <span className="text-[11px] tracking-[0.16em] uppercase text-[#BDBDBD]">Products</span>
            <p className="mt-2 font-mono text-2xl font-bold text-[#D99A9D] tabular-nums">{products.length}</p>
          </div>
          <div className="border border-[#B85C62]/25 bg-[#080808] p-4">
            <span className="text-[11px] tracking-[0.16em] uppercase text-[#BDBDBD]">Orders</span>
            <p className="mt-2 font-mono text-2xl font-bold text-[#D99A9D] tabular-nums">{orders.length}</p>
          </div>
          <div className="border border-[#B85C62]/25 bg-[#080808] p-4">
            <span className="text-[11px] tracking-[0.16em] uppercase text-[#BDBDBD]">Early Access</span>
            <p className="mt-2 font-mono text-2xl font-bold text-[#D99A9D] tabular-nums">{subscribers.length}</p>
          </div>
          <div className="border border-[#B85C62]/25 bg-[#080808] p-4">
            <span className="text-[11px] tracking-[0.16em] uppercase text-[#BDBDBD]">WhatsApp &amp; Card</span>
            <p className="mt-2 font-mono text-xs text-[#D99A9D] uppercase">
              {paymentMethods.nardopayConfigured ? 'NardoPay Live' : 'Card Pending'} ·{' '}
              {paymentMethods.whatsappOrderingConfigured ? 'WA Active' : 'WA Number Needed'}
            </p>
          </div>
        </div>

        {settingsForm?.whatsapp_ordering_enabled && !paymentMethods.whatsappOrderingConfigured && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-[#B85C62]/50 bg-[#0D0D0D] px-4 py-3 text-xs">
            <p className="text-neutral-200">
              WhatsApp Ordering is enabled, but no CRESCENT WhatsApp Business number has been saved yet.
            </p>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className="border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
            >
              Set WhatsApp Number
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="mb-8 flex flex-nowrap overflow-x-auto sm:flex-wrap gap-2 border-b border-white/15 pb-4">
          {(
            [
              { id: 'products', label: 'Products' },
              { id: 'orders', label: 'Orders' },
              { id: 'shipping', label: 'Shipping & Pricing' },
              { id: 'subscribers', label: 'Early Access' },
              { id: 'waitlist', label: 'WAITLIST' },
              { id: 'website', label: 'Site & SEO' },
              { id: 'settings', label: 'Store Settings' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[42px] px-4 sm:px-5 py-2 text-xs tracking-[0.16em] uppercase transition-colors whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'border border-[#CE777C]/60 bg-[#873D43] text-white font-semibold'
                  : 'border border-white/15 text-[#BDBDBD] hover:border-[#B85C62]/70 hover:text-[#D99A9D]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {feedback && (
          <div className="mb-6 border border-[#B85C62]/60 bg-[#57282D]/50 px-4 py-3 text-xs text-[#D99A9D]">{feedback}</div>
        )}
        {errorMsg && (
          <div className="mb-6 border border-[#B85C62] bg-[#57282D]/70 px-4 py-3 text-xs text-white">{errorMsg}</div>
        )}

        {/* TAB 1: PRODUCTS */}
        {activeTab === 'products' && (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-3xl text-[#D99A9D]">Product Management</h1>
                <p className="text-xs text-[#BDBDBD]">
                  Upload front and back studio photography, manage category visibility, sizes, pricing, and drop order.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...EMPTY_DRAFT, sort_order: products.length });
                  setShowProductForm(true);
                }}
                className="inline-flex min-h-[44px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-5 py-2.5 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
              >
                <Plus className="h-4 w-4" />
                <span>Add Product</span>
              </button>
            </div>

            {/* Category Visibility Control Panel */}
            <div className="border border-[#B85C62]/30 bg-[#080808] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-[#D99A9D]">
                    Public Category Visibility
                  </h2>
                  <p className="mt-1 text-xs text-[#BDBDBD]">
                    Show or hide individual categories on the public website without deleting categories or products.
                  </p>
                </div>
                <span className="border border-white/15 bg-black px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] uppercase text-[#BDBDBD]">
                  {categoriesList.filter((c) => c.visible).length} / {categoriesList.length} Visible
                </span>
              </div>

              {categoriesList.length === 0 ? (
                <p className="text-xs text-[#BDBDBD]">No categories loaded yet.</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {categoriesList.map((cat) => {
                    const busyToggle = togglingCategorySlug === cat.slug;
                    return (
                      <div
                        key={cat.slug}
                        className={`flex items-center justify-between gap-3 border px-4 py-3 transition-colors ${
                          cat.visible
                            ? 'border-[#B85C62]/40 bg-black/80'
                            : 'border-white/15 bg-[#050506]'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-xs font-semibold tracking-[0.12em] uppercase text-white">
                              {cat.name}
                            </span>
                            <span
                              className={`border px-1.5 py-0.5 font-mono text-[9px] tracking-[0.12em] uppercase ${
                                cat.visible
                                  ? 'border-[#B85C62]/60 bg-[#57282D]/60 text-[#D99A9D]'
                                  : 'border-white/20 bg-white/5 text-[#BDBDBD]'
                              }`}
                            >
                              {cat.visible ? 'Visible' : 'Hidden'}
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-[10px] text-[#BDBDBD]">
                            {cat.product_count} item{cat.product_count === 1 ? '' : 's'} · {cat.published_count} published
                          </p>
                        </div>

                        <button
                          type="button"
                          role="switch"
                          aria-checked={cat.visible}
                          aria-label={`${cat.visible ? 'Hide' : 'Show'} ${cat.name} category`}
                          disabled={busyToggle}
                          onClick={() => void handleToggleCategoryVisibility(cat)}
                          className={`inline-flex min-h-[34px] shrink-0 items-center gap-1.5 border px-3 py-1 text-[10px] font-semibold tracking-[0.14em] uppercase transition-colors disabled:opacity-50 ${
                            cat.visible
                              ? 'border-[#B85C62]/75 bg-[#873D43] text-white hover:bg-[#B85C62]'
                              : 'border-white/25 bg-black text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]'
                          }`}
                        >
                          {cat.visible ? (
                            <>
                              <Eye className="h-3 w-3" />
                              <span>{busyToggle ? 'Saving...' : 'Hide'}</span>
                            </>
                          ) : (
                            <>
                              <EyeOff className="h-3 w-3" />
                              <span>{busyToggle ? 'Saving...' : 'Show'}</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {showProductForm && (
              <form
                onSubmit={handleSaveProduct}
                className="border border-white/20 bg-[#080808] p-6 sm:p-8 space-y-6"
              >
                <div className="flex items-center justify-between border-b border-white/10 pb-4">
                  <h2 className="font-display text-2xl text-white">
                    {draft.id ? 'Edit Product' : 'New CRESCENT Piece'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProductForm(false);
                      setDraft(EMPTY_DRAFT);
                    }}
                    className="text-xs tracking-[0.14em] uppercase text-neutral-400 hover:text-white"
                  >
                    Cancel
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                      Product Name
                    </label>
                    <input
                      type="text"
                      required
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      placeholder="e.g. Layered Distressed Cargo Denim"
                      className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                        Category
                      </label>
                      <input
                        type="text"
                        value={draft.category}
                        onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                        placeholder="Denim"
                        className="w-full border border-white/20 bg-black px-3 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                        Selling Price
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        required
                        value={draft.price}
                        onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                        placeholder="1200"
                        className="w-full border border-white/20 bg-black px-3 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                        Currency
                      </label>
                      <select
                        value={draft.currency}
                        onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
                        className="w-full border border-white/20 bg-black px-3 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      >
                        <option value="MAD">MAD</option>
                        <option value="USD">USD</option>
                        <option value="EUR">EUR</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Previous / Original Price & Automatic Discount Calculation */}
                {(() => {
                  const sellNum = Number(draft.price);
                  const origNum = Number(draft.compare_at_price);
                  const validDiscount =
                    Number.isFinite(sellNum) &&
                    Number.isFinite(origNum) &&
                    origNum > sellNum &&
                    origNum > 0;
                  const pct = validDiscount
                    ? Math.round(((origNum - sellNum) / origNum) * 100)
                    : 0;
                  return (
                    <div className="grid grid-cols-1 gap-4 border border-white/10 bg-black/60 p-4 md:grid-cols-3 md:items-end">
                      <div>
                        <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                          Previous / Original Price (Optional)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={draft.compare_at_price}
                          onChange={(e) =>
                            setDraft({ ...draft, compare_at_price: e.target.value })
                          }
                          placeholder="Leave blank if no prior price"
                          className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                        />
                      </div>
                      <div className="flex min-h-[42px] items-center justify-between border border-white/10 bg-[#080808] px-3.5 py-2">
                        <span className="text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                          Auto Discount
                        </span>
                        <span className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                          {validDiscount && pct >= 1 ? `-${pct}%` : '—'}
                        </span>
                      </div>
                      <label className="flex min-h-[42px] cursor-pointer items-center gap-2.5 border border-white/10 bg-[#080808] px-3.5 py-2 text-xs text-neutral-200">
                        <input
                          type="checkbox"
                          checked={draft.show_compare_at_price}
                          onChange={(e) =>
                            setDraft({ ...draft, show_compare_at_price: e.target.checked })
                          }
                          className="h-4 w-4 accent-[#B85C62]"
                        />
                        <span>Display Previous Price &amp; Discount</span>
                      </label>
                    </div>
                  );
                })()}

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Description
                  </label>
                  <textarea
                    rows={3}
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                    placeholder="Fabric weight, cut-out details, distressed finishing, fit notes..."
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                      Available Sizes (comma separated)
                    </label>
                    <input
                      type="text"
                      required
                      value={draft.sizesInput}
                      onChange={(e) => setDraft({ ...draft, sizesInput: e.target.value })}
                      placeholder="S, M, L, XL"
                      className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                      Display Order
                    </label>
                    <input
                      type="number"
                      value={draft.sort_order}
                      onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })}
                      className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                </div>

                {/* Front & Back Image Uploaders */}
                <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                  <div className="border border-white/15 bg-black p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs tracking-[0.14em] uppercase text-white">Front Image</span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 border border-white/25 px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-white hover:bg-white hover:text-black transition-colors">
                        <Upload className="h-3.5 w-3.5" />
                        <span>{uploadingField === 'front' ? 'Uploading...' : 'Upload File'}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => void handleImageFileChange('front', e.target.files?.[0])}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={draft.front_image_url}
                      onChange={(e) => setDraft({ ...draft, front_image_url: e.target.value })}
                      placeholder="Or paste image URL (/api/media/... or https://...)"
                      className="w-full border border-white/15 bg-[#0A0A0A] px-3 py-2 text-xs text-white focus:border-[#B85C62] focus:outline-none"
                    />
                    {draft.front_image_url && (
                      <img
                        src={draft.front_image_url}
                        alt="Front preview"
                        referrerPolicy="no-referrer"
                        className="h-36 w-28 object-cover border border-white/10"
                      />
                    )}
                  </div>

                  <div className="border border-white/15 bg-black p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs tracking-[0.14em] uppercase text-white">Back Image</span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 border border-white/25 px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-white hover:bg-white hover:text-black transition-colors">
                        <Upload className="h-3.5 w-3.5" />
                        <span>{uploadingField === 'back' ? 'Uploading...' : 'Upload File'}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => void handleImageFileChange('back', e.target.files?.[0])}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={draft.back_image_url}
                      onChange={(e) => setDraft({ ...draft, back_image_url: e.target.value })}
                      placeholder="Or paste back image URL"
                      className="w-full border border-white/15 bg-[#0A0A0A] px-3 py-2 text-xs text-white focus:border-[#B85C62] focus:outline-none"
                    />
                    {draft.back_image_url && (
                      <img
                        src={draft.back_image_url}
                        alt="Back preview"
                        referrerPolicy="no-referrer"
                        className="h-36 w-28 object-cover border border-white/10"
                      />
                    )}
                  </div>
                </div>

                {/* Per-Product Garment Size Guide (cm) */}
                <SizeGuideEditor
                  rows={draft.size_guide}
                  productSizesInput={draft.sizesInput}
                  published={draft.published}
                  onChange={(size_guide) => setDraft({ ...draft, size_guide })}
                />

                <div className="flex flex-wrap items-center gap-6">
                  <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.published}
                      onChange={(e) => setDraft({ ...draft, published: e.target.checked })}
                      className="h-4 w-4 accent-[#B85C62]"
                    />
                    <span>Published to Storefront</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.sold_out}
                      onChange={(e) => setDraft({ ...draft, sold_out: e.target.checked })}
                      className="h-4 w-4 accent-[#B85C62]"
                    />
                    <span>Mark as Sold Out</span>
                  </label>
                </div>

                <div className="flex justify-end gap-3 border-t border-white/10 pt-4">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProductForm(false);
                      setDraft(EMPTY_DRAFT);
                    }}
                    className="min-h-[44px] border border-white/20 px-5 py-2 text-xs tracking-[0.16em] uppercase text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-[44px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-2 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    {busy ? 'Saving...' : draft.id ? 'Update Product' : 'Save Product'}
                  </button>
                </div>
              </form>
            )}

            {products.length === 0 ? (
              <div className="border border-white/10 bg-[#080808] p-12 text-center">
                <p className="font-display text-2xl text-white">No products in catalog yet.</p>
                <p className="mt-2 text-xs text-[#BDBDBD]">
                  The storefront starts completely empty. Click &ldquo;Add Product&rdquo; when you are ready to release
                  a CRESCENT piece.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-white/10 border border-white/10 bg-[#080808]">
                {products.map((product, idx) => {
                  const isCategoryHidden = hiddenCategorySlugs.has(
                    resolveCategorySlug(product.category)
                  );
                  return (
                  <div
                    key={product.id}
                    className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-4">
                      <div className="h-20 w-16 shrink-0 overflow-hidden border border-white/10 bg-black">
                        {product.front_image_url ? (
                          <img
                            src={product.front_image_url}
                            alt={product.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                      </div>
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase text-[#BDBDBD]">
                          <span>{product.category}</span>
                          {isCategoryHidden && (
                            <span className="border border-[#B85C62]/70 bg-[#57282D]/60 px-2 py-0.5 font-mono text-[10px] tracking-[0.12em] uppercase text-[#D99A9D]">
                              Category Hidden
                            </span>
                          )}
                          <span aria-hidden="true">·</span>
                          <span>{product.published ? 'Published' : 'Draft'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{product.sold_out ? 'Sold Out' : 'Available'}</span>
                        </div>
                        <h3 className="text-base font-medium text-white">{product.name}</h3>
                        <p className="font-mono text-xs text-[#D99A9D] tabular-nums">
                          {formatMoney(product.price, product.currency)}
                          {product.show_compare_at_price &&
                          typeof product.compare_at_price === 'number' &&
                          product.compare_at_price > product.price ? (
                            <>
                              {' '}
                              <span className="text-[#BDBDBD] line-through">
                                {formatMoney(product.compare_at_price, product.currency)}
                              </span>{' '}
                              <span className="border border-[#B85C62]/70 bg-[#57282D]/60 px-1.5 py-0.5 text-[10px] text-[#D99A9D]">
                                -
                                {Math.round(
                                  ((product.compare_at_price - product.price) /
                                    product.compare_at_price) *
                                    100
                                )}
                                %
                              </span>
                            </>
                          ) : null}{' '}
                          <span className="text-[#BDBDBD]">· Sizes: {product.sizes.join(', ')}</span>
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => void handleReorderProduct(idx, -1)}
                        aria-label="Move up"
                        className="flex h-9 w-9 items-center justify-center border border-white/15 text-neutral-300 hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === products.length - 1}
                        onClick={() => void handleReorderProduct(idx, 1)}
                        aria-label="Move down"
                        className="flex h-9 w-9 items-center justify-center border border-white/15 text-neutral-300 hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickUpdateProduct(product.id, { published: !product.published })}
                        className="inline-flex h-9 items-center gap-1.5 border border-white/15 px-3 text-[11px] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        {product.published ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        <span>{product.published ? 'Unpublish' : 'Publish'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickUpdateProduct(product.id, { sold_out: !product.sold_out })}
                        className="h-9 border border-white/15 px-3 text-[11px] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        {product.sold_out ? 'Restock' : 'Mark Sold'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEditProduct(product)}
                        className="h-9 border border-[#B85C62]/60 px-3 text-[11px] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProduct(product.id)}
                        aria-label={`Delete ${product.name}`}
                        className="flex h-9 w-9 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: ORDERS */}
        {activeTab === 'orders' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h1 className="font-display text-3xl text-[#D99A9D]">Order Management</h1>
                <p className="text-xs text-neutral-400">
                  Card payment statuses update automatically via verified NardoPay webhooks. WhatsApp orders can be
                  confirmed manually once payment is verified with the customer.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {!isFirestoreAdminConnected ? (
                  <button
                    type="button"
                    onClick={() => void handleConnectFirestoreAdmin()}
                    className="inline-flex min-h-[40px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                  >
                    <span>Connect Firestore Sync</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={syncingFirestore}
                    onClick={() => void handleSyncAllOrdersToFirestore()}
                    className="inline-flex min-h-[40px] items-center gap-2 border border-[#B85C62]/40 px-4 py-2 text-xs tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:text-[#D99A9D] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingFirestore ? 'animate-spin' : ''}`} />
                    <span>{syncingFirestore ? 'Syncing Firestore...' : 'Sync Tracking to Firestore'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="inline-flex min-h-[40px] items-center gap-2 border border-white/20 px-4 py-2 text-xs tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:text-[#D99A9D]"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Refresh Orders</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'all', label: `All (${orderCounts.all})` },
                  {
                    id: 'awaiting_verification',
                    label: `Awaiting Verification (${orderCounts.awaiting_verification})`,
                  },
                  { id: 'pending', label: `Pending (${orderCounts.pending})` },
                  { id: 'confirmed', label: `Confirmed (${orderCounts.confirmed})` },
                  { id: 'declined', label: `Declined (${orderCounts.declined})` },
                  { id: 'shipped', label: `Shipped (${orderCounts.shipped})` },
                  { id: 'delivered', label: `Delivered (${orderCounts.delivered})` },
                  { id: 'paid', label: `Paid (${orderCounts.paid})` },
                  { id: 'failed', label: `Failed (${orderCounts.failed})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setOrderFilter(tab.id)}
                  className={`min-h-[36px] px-3.5 py-1.5 text-[11px] tracking-[0.14em] uppercase transition-colors ${
                    orderFilter === tab.id
                      ? 'border border-[#CE777C]/60 bg-[#873D43] text-white font-semibold'
                      : 'border border-white/15 text-neutral-300 hover:border-[#CE777C]/60 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {filteredOrders.length === 0 ? (
              <div className="border border-white/10 bg-[#080808] p-12 text-center text-sm text-neutral-400">
                {orders.length === 0
                  ? 'No orders have been placed yet.'
                  : `No ${formatOrderStatusLabel(orderFilter).toLowerCase()} orders found.`}
              </div>
            ) : (
              <div className="space-y-4">
                {filteredOrders.map((order) => {
                  const isWhatsApp =
                    order.payment_method === 'whatsapp' ||
                    order.payment_provider === 'whatsapp' ||
                    order.order_source === 'whatsapp';
                  const providerLabel = isWhatsApp
                    ? 'WhatsApp'
                    : order.payment_provider === 'nardopay' || order.payment_method === 'nardopay'
                      ? 'NardoPay'
                      : order.payment_provider || order.payment_method;
                  const nardoRef = order.nardopay_tran_ref || order.paytabs_tran_ref;
                  const isPaid = order.payment_status === 'paid';
                  const liveCatalogTotal = Math.round(
                    order.items.reduce((sum, item) => {
                      const prod = productById.get(item.productId);
                      const unit = prod ? Number(prod.price) : Number(item.price);
                      return sum + unit * Math.max(1, Number(item.quantity || 1));
                    }, 0) * 100
                  ) / 100;
                  const catalogPriceDiffers =
                    isWhatsApp &&
                    products.length > 0 &&
                    Math.abs(liveCatalogTotal + Number(order.shipping_fee || 0) - Number(order.total)) >= 0.01;

                  return (
                    <div key={order.id} className="border border-white/15 bg-[#080808] p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="font-mono text-base font-bold text-white">
                              {order.order_number}
                            </span>
                            <span className="border border-white/20 bg-black px-2 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase text-neutral-200">
                              {providerLabel}
                            </span>
                            <span
                              className={`border px-2 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                                isPaid
                                  ? 'border-[#D99A9D]/80 bg-[#D99A9D] text-[#0B0607] font-semibold'
                                  : order.payment_status === 'failed'
                                    ? 'border-[#B85C62]/30 bg-[#57282D]/30 text-neutral-300'
                                    : 'border-[#B85C62]/40 bg-black text-[#D99A9D]'
                              }`}
                            >
                              {order.payment_status}
                            </span>
                            <span
                              className={`border px-2 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                                order.order_status === 'awaiting_verification'
                                  ? 'border-[#B85C62]/60 bg-[#57282D]/60 text-[#D99A9D] font-semibold'
                                  : 'border-white/20 bg-black text-neutral-300'
                              }`}
                            >
                              {formatOrderStatusLabel(order.order_status)}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                            <span>Ordered: {new Date(order.created_at).toLocaleString()}</span>
                            {order.paid_at && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Paid: {new Date(order.paid_at).toLocaleString()}</span>
                              </>
                            )}
                            {nardoRef && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-neutral-200">
                                  {isWhatsApp ? 'Ref' : 'NardoPay Ref'}: {nardoRef}
                                </span>
                              </>
                            )}
                            {order.nardopay_link_id && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-neutral-400">Link: {order.nardopay_link_id}</span>
                              </>
                            )}
                          </div>
                          {order.failure_reason && order.payment_status === 'failed' && (
                            <p className="mt-1.5 text-xs text-neutral-400">
                              Failure note: {order.failure_reason}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-mono text-base font-bold text-[#D99A9D] tabular-nums">
                            {formatMoney(order.total, order.currency)}
                          </span>
                          {isWhatsApp ? (
                            <>
                              {order.order_status !== 'confirmed' && (
                                <button
                                  type="button"
                                  disabled={verifyingOrderId === order.id}
                                  onClick={() => void handleVerifyWhatsAppOrder(order, false)}
                                  className="min-h-[34px] border border-[#B85C62]/60 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                                >
                                  {verifyingOrderId === order.id
                                    ? 'Verifying...'
                                    : 'Confirm Order & DB Price'}
                                </button>
                              )}
                              {catalogPriceDiffers && (
                                <button
                                  type="button"
                                  disabled={verifyingOrderId === order.id}
                                  onClick={() => void handleVerifyWhatsAppOrder(order, true)}
                                  className="min-h-[34px] border border-[#B85C62]/50 bg-black px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                                >
                                  Recalculate DB
                                </button>
                              )}
                            </>
                          ) : (
                            order.order_status !== 'confirmed' && (
                              <button
                                type="button"
                                onClick={() => void handleOrderStatusChange(order.id, 'confirmed')}
                                className="min-h-[34px] border border-[#B85C62]/60 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                              >
                                Accept
                              </button>
                            )
                          )}
                          {order.order_status !== 'declined' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderStatusChange(order.id, 'declined')}
                              className="min-h-[34px] border border-white/20 bg-black px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-neutral-300 transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                            >
                              Decline
                            </button>
                          )}
                          {isWhatsApp && !isPaid && (
                            <button
                              type="button"
                              onClick={() => void handleConfirmWhatsAppPayment(order)}
                              className="min-h-[34px] border border-[#B85C62]/75 bg-[#873D43] px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                            >
                              Confirm Payment
                            </button>
                          )}
                          <select
                            value={order.order_status}
                            onChange={(e) => void handleOrderStatusChange(order.id, e.target.value as OrderStatus)}
                            aria-label={`Order status for ${order.order_number}`}
                            className="border border-white/25 bg-black px-3 py-1.5 text-xs uppercase text-white focus:border-[#B85C62] focus:outline-none"
                          >
                            <option value="awaiting_verification">Awaiting Owner Verification</option>
                            <option value="processing">Processing</option>
                            <option value="confirmed">Confirmed</option>
                            <option value="declined">Declined</option>
                            <option value="shipped" disabled={!isPaid}>
                              Shipped
                            </option>
                            <option value="delivered" disabled={!isPaid}>
                              Delivered
                            </option>
                            <option value="cancelled">Cancelled</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => setReceiptOrder(order)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 border border-[#B85C62]/65 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                          >
                            <ReceiptIcon className="h-3.5 w-3.5" />
                            <Printer className="h-3.5 w-3.5" />
                            <span>Receipt</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void downloadOrderReceiptPdf(order)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>PDF</span>
                          </button>
                        </div>
                      </div>

                      {isWhatsApp && (
                        <div className="border border-[#B85C62]/30 bg-[#57282D]/20 px-3.5 py-2.5 text-[11px] text-neutral-300 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono uppercase tracking-[0.12em] text-[#D99A9D]">
                            DB-Verified Pricing (WhatsApp message text prices ignored)
                          </span>
                          <span className="font-mono text-white">
                            Server Total: {formatMoney(order.total, order.currency)}
                            {catalogPriceDiffers
                              ? ` · Live Catalog: ${formatMoney(liveCatalogTotal + Number(order.shipping_fee || 0), order.currency)}`
                              : ''}
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-4 text-xs md:grid-cols-2">
                        <div className="space-y-1 text-neutral-300">
                          <p className="uppercase tracking-[0.14em] text-neutral-500">Customer &amp; Shipping</p>
                          <p className="text-white font-medium">{order.customer_name}</p>
                          {order.customer_email && <p>{order.customer_email}</p>}
                          <p className="font-mono">{order.customer_phone}</p>
                          <p>
                            {[order.shipping_address, order.shipping_city, order.shipping_country]
                              .filter((part) => Boolean(part && part.trim()))
                              .join(', ')}
                          </p>
                        </div>

                        <div className="space-y-1 text-neutral-300">
                          <p className="uppercase tracking-[0.14em] text-neutral-500">
                            {isWhatsApp ? 'Database-Verified Line Items' : 'Purchased Pieces'}
                          </p>
                          {order.items.map((item, idx) => {
                            const prod = productById.get(item.productId);
                            const origUnit =
                              item.original_price && item.original_price > item.price
                                ? item.original_price
                                : prod?.show_compare_at_price &&
                                    typeof prod.compare_at_price === 'number' &&
                                    prod.compare_at_price > item.price
                                  ? prod.compare_at_price
                                  : null;
                            const pct =
                              item.discount_percent && item.discount_percent >= 1
                                ? item.discount_percent
                                : origUnit
                                  ? Math.round(((origUnit - item.price) / origUnit) * 100)
                                  : 0;
                            return (
                              <div key={idx} className="flex justify-between gap-2">
                                <span>
                                  {item.name} ({item.size}) × {item.quantity}{' '}
                                  <span className="font-mono text-[10px] text-neutral-500">
                                    @{formatMoney(item.price, order.currency)}
                                  </span>
                                  {origUnit && pct >= 1 && (
                                    <span className="ml-1 font-mono text-[10px] text-neutral-500">
                                      (<span className="line-through">{formatMoney(origUnit, order.currency)}</span> -{pct}%)
                                    </span>
                                  )}
                                </span>
                                <span className="font-mono tabular-nums text-white shrink-0">
                                  {formatMoney(item.price * item.quantity, order.currency)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Admin-Only Internal Shipping Cost & Shipment Tracking Controls */}
                      <div className="border-t border-white/10 pt-3 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="uppercase tracking-[0.14em] text-neutral-500">
                            CRESCENT Internal Shipping &amp; Tracking (Cost Hidden From Customer)
                          </span>
                          <span className="font-mono text-neutral-300">
                            Actual Cost Paid:{' '}
                            {order.internal_shipping_cost !== null && order.internal_shipping_cost !== undefined
                              ? formatMoney(order.internal_shipping_cost, order.currency)
                              : 'Not recorded'}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={orderShippingDrafts[order.id]?.internalCostInput ?? ''}
                            onChange={(e) =>
                              setOrderShippingDrafts((prev) => ({
                                ...prev,
                                [order.id]: {
                                  ...(prev[order.id] || {
                                    internalCostInput: '',
                                    carrier: '',
                                    trackingNumber: '',
                                  }),
                                  internalCostInput: e.target.value,
                                },
                              }))
                            }
                            placeholder={`Actual cost (${order.currency})`}
                            aria-label={`Internal shipping cost for ${order.order_number}`}
                            className="h-9 border border-white/20 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                          <input
                            type="text"
                            maxLength={120}
                            value={orderShippingDrafts[order.id]?.carrier ?? ''}
                            onChange={(e) =>
                              setOrderShippingDrafts((prev) => ({
                                ...prev,
                                [order.id]: {
                                  ...(prev[order.id] || {
                                    internalCostInput: '',
                                    carrier: '',
                                    trackingNumber: '',
                                  }),
                                  carrier: e.target.value,
                                },
                              }))
                            }
                            placeholder="Carrier (e.g. DHL Express)"
                            aria-label={`Carrier for ${order.order_number}`}
                            className="h-9 border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                          <input
                            type="text"
                            maxLength={120}
                            value={orderShippingDrafts[order.id]?.trackingNumber ?? ''}
                            onChange={(e) =>
                              setOrderShippingDrafts((prev) => ({
                                ...prev,
                                [order.id]: {
                                  ...(prev[order.id] || {
                                    internalCostInput: '',
                                    carrier: '',
                                    trackingNumber: '',
                                  }),
                                  trackingNumber: e.target.value,
                                },
                              }))
                            }
                            placeholder="Shipment tracking #"
                            aria-label={`Tracking number for ${order.order_number}`}
                            className="h-9 border border-white/20 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingOrderShippingId === order.id}
                            onClick={() => void handleSaveOrderShipping(order)}
                            className="min-h-[36px] border border-[#B85C62]/45 px-3.5 py-1.5 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:bg-[#873D43] transition-colors disabled:opacity-50"
                          >
                            {savingOrderShippingId === order.id ? 'Saving...' : 'Save Shipping & Tracking'}
                          </button>
                        </div>
                      </div>

                      {order.customer_id && (
                        <div className="flex flex-col gap-2 border-t border-white/10 pt-3 sm:flex-row sm:items-center">
                          <input
                            type="text"
                            maxLength={240}
                            value={trackingNotes[order.id] || ''}
                            onChange={(e) =>
                              setTrackingNotes((prev) => ({ ...prev, [order.id]: e.target.value }))
                            }
                            placeholder="Optional dispatch / courier tracking note for customer..."
                            className="h-9 flex-1 border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleOrderStatusChange(order.id, order.order_status)}
                            className="min-h-[36px] border border-[#B85C62]/45 px-3.5 py-1.5 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:bg-[#873D43] transition-colors"
                          >
                            Push Tracking Update
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: SHIPPING ZONES & FREE-SHIPPING CONTROLS */}
        {activeTab === 'shipping' && (
          <div className="space-y-10">
            <div className="space-y-2">
              <h1 className="font-display text-3xl text-[#D99A9D]">Shipping Management (Origin: Morocco)</h1>
              <p className="max-w-3xl text-xs leading-relaxed text-neutral-400">
                Control whether Free Shipping appears across the customer-facing CRESCENT website, customize its display
                label, and configure destination zones, internal shipping costs, and carrier delivery estimates below.
              </p>
            </div>

            {/* Customer-Facing Free Shipping Control Card */}
            {settingsForm && (
              <form
                onSubmit={handleSaveFreeShippingSettings}
                className="border border-[#B85C62]/40 bg-[#080808] p-5 sm:p-6 space-y-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-4">
                  <div>
                    <p className="text-[11px] tracking-[0.18em] uppercase text-[#D99A9D]">
                      Customer Storefront &amp; Receipt Display
                    </p>
                    <h2 className="mt-1 font-display text-2xl text-white">
                      Free Shipping Visibility &amp; Label
                    </h2>
                    <p className="mt-1 max-w-2xl text-xs leading-relaxed text-neutral-400">
                      Turn Free Shipping ON or OFF at any time. When disabled, every Free Shipping badge and text
                      disappears across the storefront, product pages, bag, checkout, footer, and new receipts.
                    </p>
                  </div>

                  <span
                    className={`border px-3 py-1 font-mono text-[11px] font-bold tracking-[0.14em] uppercase ${
                      settingsForm.free_shipping_enabled
                        ? 'border-[#CE777C] bg-[#873D43] text-white'
                        : 'border-white/25 bg-black text-neutral-400'
                    }`}
                  >
                    {settingsForm.free_shipping_enabled ? 'Visible to Customers' : 'Hidden Everywhere'}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <label className="flex cursor-pointer items-center justify-between gap-3 border border-white/15 bg-black px-4 py-3">
                    <div>
                      <span className="block text-xs font-semibold tracking-[0.14em] uppercase text-white">
                        Enable &amp; Show Free Shipping
                      </span>
                      <span className="mt-0.5 block text-[11px] text-neutral-400">
                        {settingsForm.free_shipping_enabled
                          ? 'Free Shipping active ($0 shipping)'
                          : 'Hidden from all customer pages'}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={settingsForm.free_shipping_enabled}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          free_shipping_enabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-[#B85C62]"
                    />
                  </label>

                  <div>
                    <label
                      htmlFor="free-shipping-label-input"
                      className="mb-1.5 block text-[11px] tracking-[0.14em] uppercase text-neutral-400"
                    >
                      Displayed Free Shipping Text
                    </label>
                    <input
                      id="free-shipping-label-input"
                      type="text"
                      maxLength={80}
                      value={settingsForm.free_shipping_label}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          free_shipping_label: e.target.value,
                        })
                      }
                      placeholder="Free Shipping"
                      disabled={!settingsForm.free_shipping_enabled}
                      className="h-11 w-full border border-white/20 bg-black px-3.5 text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none disabled:opacity-50"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="standard-shipping-fee-input"
                      className="mb-1.5 block text-[11px] tracking-[0.14em] uppercase text-neutral-400"
                    >
                      Shipping Fee When Disabled ({settingsForm.currency || 'MAD'})
                    </label>
                    <input
                      id="standard-shipping-fee-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={String(settingsForm.shipping_fee ?? 0)}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          shipping_fee: Math.max(0, Number(e.target.value || 0)),
                        })
                      }
                      disabled={settingsForm.free_shipping_enabled}
                      placeholder="0"
                      className="h-11 w-full border border-white/20 bg-black px-3.5 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none disabled:opacity-50"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <p className="text-[11px] text-neutral-400">
                    {settingsForm.free_shipping_enabled
                      ? `Live Preview: "${(settingsForm.free_shipping_label || '').trim() || 'Free Shipping'}" shown to shoppers.`
                      : Number(settingsForm.shipping_fee || 0) > 0
                        ? `Live Preview: Free Shipping hidden · Checkout charges ${formatMoney(Number(settingsForm.shipping_fee || 0), settingsForm.currency || 'MAD')}.`
                        : 'Live Preview: Free Shipping hidden everywhere · Standard delivery shown without Free Shipping wording.'}
                  </p>
                  <button
                    type="submit"
                    disabled={savingFreeShipping}
                    className="min-h-[42px] border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    {savingFreeShipping ? 'Saving...' : 'Save Free Shipping Settings'}
                  </button>
                </div>
              </form>
            )}

            {/* Zone Configuration Cards */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <h2 className="font-display text-2xl text-[#D99A9D]">Configurable Shipping Zones</h2>
                <span className="font-mono text-xs text-neutral-400">
                  {shippingZones.filter((z) => z.enabled).length} of {shippingZones.length} destinations enabled
                </span>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {shippingZones.map((zone) => {
                  const zd = zoneDrafts[zone.id];
                  if (!zd) return null;
                  return (
                    <div key={zone.id} className="border border-white/15 bg-[#080808] p-5 space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
                        <div>
                          <p className="text-[10px] tracking-[0.16em] uppercase text-neutral-500">
                            {zone.region_group}
                          </p>
                          <h3 className="font-display text-xl text-white">{zone.country_name}</h3>
                        </div>
                        <label className="inline-flex cursor-pointer items-center gap-2 border border-white/20 px-3 py-1.5 text-xs uppercase tracking-[0.12em]">
                          <input
                            type="checkbox"
                            checked={zd.enabled}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, enabled: e.target.checked },
                              }))
                            }
                            className="h-3.5 w-3.5 accent-[#B85C62]"
                          />
                          <span className={zd.enabled ? 'text-[#D99A9D] font-semibold' : 'text-neutral-400'}>
                            {zd.enabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </label>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-2">
                          <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                            Internal Shipping Cost (Hidden)
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={zd.internalCostInput}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, internalCostInput: e.target.value },
                              }))
                            }
                            placeholder="Unconfirmed — enter real rate"
                            className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                            Cost Currency
                          </label>
                          <select
                            value={zd.costCurrency}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, costCurrency: e.target.value },
                              }))
                            }
                            className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-xs text-white focus:border-[#B85C62] focus:outline-none"
                          >
                            <option value="MAD">MAD</option>
                            <option value="USD">USD</option>
                            <option value="EUR">EUR</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                            Carrier Option
                          </label>
                          <input
                            type="text"
                            value={zd.carrierName}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, carrierName: e.target.value },
                              }))
                            }
                            placeholder="Confirm carrier name..."
                            className="h-10 w-full border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                            Delivery Estimate
                          </label>
                          <input
                            type="text"
                            value={zd.deliveryEstimate}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, deliveryEstimate: e.target.value },
                              }))
                            }
                            placeholder="Confirm transit window..."
                            className="h-10 w-full border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                        </div>
                      </div>

                      {zone.id === 'other' && (
                        <div>
                          <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                            Supported Countries (comma separated)
                          </label>
                          <input
                            type="text"
                            value={zd.supportedCountriesInput}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, supportedCountriesInput: e.target.value },
                              }))
                            }
                            placeholder="e.g. Italy, Netherlands, Belgium, UAE"
                            className="h-10 w-full border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                          />
                        </div>
                      )}

                      <div>
                        <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                          Internal Notes
                        </label>
                        <input
                          type="text"
                          value={zd.notes}
                          onChange={(e) =>
                            setZoneDrafts((prev) => ({
                              ...prev,
                              [zone.id]: { ...zd, notes: e.target.value },
                            }))
                          }
                          placeholder="Carrier quote ref, weight bracket, DDP status..."
                          className="h-10 w-full border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-neutral-300">
                          <input
                            type="checkbox"
                            checked={zd.dutiesIncluded}
                            onChange={(e) =>
                              setZoneDrafts((prev) => ({
                                ...prev,
                                [zone.id]: { ...zd, dutiesIncluded: e.target.checked },
                              }))
                            }
                            className="h-3.5 w-3.5 accent-[#B85C62]"
                          />
                          <span>Duties-Paid (DDP) Arranged</span>
                        </label>

                        <button
                          type="button"
                          disabled={savingZoneId === zone.id}
                          onClick={() => void handleSaveShippingZone(zone.id)}
                          className="min-h-[38px] border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-[11px] font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                        >
                          {savingZoneId === zone.id ? 'Saving...' : 'Save Zone'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Pricing & Margin Recommendation Calculator */}
            <section className="border border-white/15 bg-[#080808] p-6 space-y-6">
              <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <h2 className="font-display text-2xl text-[#D99A9D]">
                    Free-Shipping Pricing &amp; Margin Recommendations
                  </h2>
                  <p className="mt-1 max-w-2xl text-xs leading-relaxed text-neutral-400">
                    Existing product prices are never modified automatically. Enter optional unit garment costs (COGS)
                    and your target margin to inspect how absorbed shipping affects profit per zone before applying any
                    price change.
                  </p>
                </div>
                <div className="w-44">
                  <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                    Target Gross Margin (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="95"
                    step="1"
                    value={targetMarginPct}
                    onChange={(e) => setTargetMarginPct(e.target.value)}
                    className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-xs text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              {products.length === 0 ? (
                <p className="text-xs text-neutral-400">Add products first to calculate shipping margin impacts.</p>
              ) : (
                <div className="space-y-6">
                  {products.map((product) => {
                    const cogsRaw = cogsByProductId[product.id] ?? '';
                    const cogsVal = cogsRaw.trim() !== '' ? Number(cogsRaw) : null;
                    const validCogs = cogsVal !== null && Number.isFinite(cogsVal) && cogsVal >= 0 ? cogsVal : null;
                    const parsedTargetMargin = Math.min(95, Math.max(0, Number(targetMarginPct) || 0)) / 100;
                    const zonesWithCost = shippingZones.filter(
                      (z) => z.internal_cost !== null && z.internal_cost !== undefined
                    );

                    return (
                      <div key={product.id} className="border border-white/15 bg-black p-5 space-y-4">
                        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-3">
                          <div>
                            <h3 className="text-sm font-medium uppercase tracking-[0.08em] text-white">
                              {product.name}
                            </h3>
                            <p className="mt-0.5 font-mono text-xs text-neutral-400">
                              Current Price: {formatMoney(product.price, product.currency)}
                            </p>
                          </div>
                          <div className="w-full sm:w-52">
                            <label className="mb-1 block text-[10px] tracking-[0.14em] uppercase text-neutral-500">
                              Unit Production Cost / COGS ({product.currency})
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={cogsRaw}
                              onChange={(e) =>
                                setCogsByProductId((prev) => ({ ...prev, [product.id]: e.target.value }))
                              }
                              placeholder="Optional (e.g. 350)"
                              className="h-9 w-full border border-white/20 bg-[#080808] px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                            />
                          </div>
                        </div>

                        {zonesWithCost.length === 0 ? (
                          <p className="text-xs text-neutral-500">
                            No internal shipping costs configured yet. Enter confirmed shipping costs in the zones
                            above to generate exact margin impacts and price recommendations.
                          </p>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-white/10 text-[10px] tracking-[0.14em] uppercase text-neutral-500">
                                <tr>
                                  <th className="py-2 pr-4">Zone</th>
                                  <th className="py-2 pr-4">Shipping Cost</th>
                                  <th className="py-2 pr-4">Ship % of Price</th>
                                  <th className="py-2 pr-4">Net / Margin Impact</th>
                                  <th className="py-2 pr-4">Recommended Price</th>
                                  <th className="py-2 text-right">Manual Action</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/10">
                                {zonesWithCost.map((z) => {
                                  const shipCost = Number(z.internal_cost || 0);
                                  const shipPct = product.price > 0 ? (shipCost / product.price) * 100 : 0;
                                  const netRevenue = product.price - shipCost;

                                  const marginWithoutShip =
                                    validCogs !== null && product.price > 0
                                      ? ((product.price - validCogs) / product.price) * 100
                                      : null;
                                  const marginWithShip =
                                    validCogs !== null && product.price > 0
                                      ? ((product.price - validCogs - shipCost) / product.price) * 100
                                      : null;

                                  const maintainProfitRec = Math.ceil(product.price + shipCost);
                                  const targetMarginRec =
                                    validCogs !== null && parsedTargetMargin < 0.99
                                      ? Math.ceil((validCogs + shipCost) / (1 - parsedTargetMargin))
                                      : maintainProfitRec;

                                  return (
                                    <tr key={z.id} className="text-neutral-300">
                                      <td className="py-2.5 pr-4 font-medium text-white">
                                        {z.country_name}
                                        {!z.enabled && (
                                          <span className="ml-2 text-[10px] text-neutral-500 uppercase">
                                            (Disabled)
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-2.5 pr-4 font-mono tabular-nums">
                                        {formatMoney(shipCost, z.cost_currency)}
                                      </td>
                                      <td className="py-2.5 pr-4 font-mono tabular-nums">
                                        {shipPct.toFixed(1)}%
                                      </td>
                                      <td className="py-2.5 pr-4 font-mono text-[11px] tabular-nums">
                                        {validCogs !== null &&
                                        marginWithoutShip !== null &&
                                        marginWithShip !== null ? (
                                          <span>
                                            Profit {formatMoney(product.price - validCogs - shipCost, product.currency)} ·{' '}
                                            {marginWithShip.toFixed(1)}% (vs {marginWithoutShip.toFixed(1)}% w/o ship)
                                          </span>
                                        ) : (
                                          <span>Net {formatMoney(netRevenue, product.currency)} (-{shipPct.toFixed(1)}%)</span>
                                        )}
                                      </td>
                                      <td className="py-2.5 pr-4 font-mono text-white tabular-nums">
                                        {formatMoney(targetMarginRec, product.currency)}
                                        {validCogs !== null && targetMarginRec !== maintainProfitRec && (
                                          <span className="block text-[10px] text-neutral-500">
                                            Breakeven add-on: {formatMoney(maintainProfitRec, product.currency)}
                                          </span>
                                        )}
                                      </td>
                                      <td className="py-2.5 text-right">
                                        <button
                                          type="button"
                                          disabled={applyingPriceProductId === product.id}
                                          onClick={() => void handleApplyRecommendedPrice(product, targetMarginRec)}
                                          className="border border-[#B85C62]/50 px-3 py-1 text-[10px] tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                                        >
                                          {applyingPriceProductId === product.id ? 'Applying...' : 'Apply Price'}
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 3: EARLY ACCESS SCHEDULED DELIVERY & VIP SUBSCRIBERS */}
        {activeTab === 'subscribers' && (
          <div className="space-y-10">
            <EarlyAccessDeliveryManager
              ownerToken={ownerToken}
              isFirestoreAdminConnected={isFirestoreAdminConnected}
              onConnectFirestoreAdmin={handleConnectFirestoreAdmin}
              onOpenSettings={() => setActiveTab('settings')}
              onNotify={notify}
              onError={setErrorMsg}
            />

            <div className="space-y-6 border-t border-white/15 pt-8">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-2xl sm:text-3xl text-[#D99A9D]">
                    Early Access Phone List (SMS / WhatsApp)
                  </h2>
                  <p className="text-xs text-neutral-400">
                    Phone numbers registered for private CRESCENT drop alerts.
                  </p>
                </div>
              <div className="flex w-full sm:w-auto flex-wrap items-center gap-2 sm:gap-3">
                <input
                  type="search"
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder="Search phone..."
                  className="h-10 w-full sm:w-auto min-w-0 flex-1 sm:flex-initial border border-white/20 bg-black px-3 text-base sm:text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                />
                <button
                  type="button"
                  disabled={subscribers.length === 0}
                  onClick={() => void handleCopyNumbers()}
                  className="inline-flex h-10 items-center gap-2 border border-[#B85C62]/45 px-3 sm:px-4 text-[11px] sm:text-xs tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:opacity-40 whitespace-nowrap"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Numbers</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyInviteTemplate()}
                  className="inline-flex h-10 items-center gap-2 border border-[#B85C62]/45 px-3 sm:px-4 text-[11px] sm:text-xs tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white whitespace-nowrap"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Invite Text</span>
                </button>
                <button
                  type="button"
                  disabled={subscribers.length === 0}
                  onClick={handleExportSubscribersCsv}
                  className="inline-flex h-10 items-center gap-2 border border-[#B85C62]/45 px-3 sm:px-4 text-[11px] sm:text-xs tracking-[0.14em] uppercase text-white hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:opacity-40 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {filteredSubscribers.length === 0 ? (
              <div className="border border-white/10 bg-[#080808] p-12 text-center text-sm text-neutral-400">
                No early access subscribers recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto border border-white/10 bg-[#080808]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-white/10 text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                    <tr>
                      <th className="px-4 py-3">Country Code</th>
                      <th className="px-4 py-3">Phone Number</th>
                      <th className="px-4 py-3">Subscribed Date</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {filteredSubscribers.map((sub) => (
                      <tr key={sub.id} className="hover:bg-white/[0.02]">
                        <td className="px-4 py-3 font-mono text-neutral-300">{sub.country_code}</td>
                        <td className="px-4 py-3 font-mono text-white">{sub.full_phone}</td>
                        <td className="px-4 py-3 font-mono text-neutral-400 tabular-nums">
                          {new Date(sub.created_at).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteSubscriber(sub.id)}
                            aria-label={`Remove ${sub.full_phone}`}
                            className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            </div>
          </div>
        )}

        {/* TAB 4: FIRESTORE EMAIL WAITLIST */}
        {activeTab === 'waitlist' && (
          <WaitlistManager
            isFirestoreAdminConnected={isFirestoreAdminConnected}
            onConnectFirestoreAdmin={handleConnectFirestoreAdmin}
            onNotify={notify}
            onError={setErrorMsg}
          />
        )}

        {/* TAB 4B: SITE & SEO EDITOR */}
        {activeTab === 'website' && settingsForm && (
          <form onSubmit={handleSaveSettings} className="space-y-8">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/15 pb-5">
              <div>
                <h1 className="font-display text-3xl text-[#D99A9D]">Website, SEO &amp; Early Access</h1>
                <p className="mt-1 text-xs text-neutral-400">
                  Update live &lt;title&gt; and &lt;meta&gt; OpenGraph tags in index.html, edit storefront copy, and control Early Access lock behavior.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('products')}
                  className="border border-white/20 px-3 py-2 text-[11px] tracking-[0.14em] uppercase text-neutral-300 hover:border-[#CE777C] hover:text-[#D99A9D]"
                >
                  Edit Catalog
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('subscribers')}
                  className="border border-white/20 px-3 py-2 text-[11px] tracking-[0.14em] uppercase text-neutral-300 hover:border-[#CE777C] hover:text-[#D99A9D]"
                >
                  VIP List ({subscribers.length})
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[40px] border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                >
                  {busy ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>

            {/* Section 1: Dynamic index.html Meta Tags & Social Preview */}
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="space-y-5 border border-white/15 bg-[#080808] p-6 lg:col-span-7">
                <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-[#D99A9D]" />
                    <h2 className="text-xs tracking-[0.18em] uppercase text-[#D99A9D]">
                      index.html Meta Tags &amp; OpenGraph
                    </h2>
                  </div>
                  <span className="font-mono text-[10px] tracking-[0.14em] uppercase text-neutral-500">
                    Database Driven
                  </span>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="seo-site-title"
                      className="text-xs tracking-[0.14em] uppercase text-neutral-400"
                    >
                      Site Title (&lt;title&gt; &amp; og:title)
                    </label>
                    <span className="font-mono text-[10px] text-neutral-500 tabular-nums">
                      {(settingsForm.site_title || '').length}/120
                    </span>
                  </div>
                  <input
                    id="seo-site-title"
                    type="text"
                    maxLength={120}
                    value={settingsForm.site_title}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, site_title: e.target.value })
                    }
                    placeholder="CRESCENT | Moroccan Streetwear Brand"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <label
                      htmlFor="seo-site-description"
                      className="text-xs tracking-[0.14em] uppercase text-neutral-400"
                    >
                      Meta Description (description &amp; og:description)
                    </label>
                    <span className="font-mono text-[10px] text-neutral-500 tabular-nums">
                      {(settingsForm.site_description || '').length}/320
                    </span>
                  </div>
                  <textarea
                    id="seo-site-description"
                    rows={3}
                    maxLength={320}
                    value={settingsForm.site_description}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, site_description: e.target.value })
                    }
                    placeholder="CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops."
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div className="space-y-3">
                  <label
                    htmlFor="seo-og-image-url"
                    className="block text-xs tracking-[0.14em] uppercase text-neutral-400"
                  >
                    OG:Image URL (og:image &amp; twitter:image)
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id="seo-og-image-url"
                      type="text"
                      maxLength={500}
                      value={settingsForm.og_image_url}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, og_image_url: e.target.value })
                      }
                      placeholder="/og-crescent.png or https://..."
                      className="flex-1 border border-white/20 bg-black px-3.5 py-2.5 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                    <label className="inline-flex min-h-[42px] cursor-pointer items-center justify-center gap-2 border border-[#B85C62]/50 bg-black px-4 text-[11px] tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white whitespace-nowrap">
                      <Upload className="h-3.5 w-3.5" />
                      <span>{uploadingField === 'og' ? 'Uploading...' : 'Upload'}</span>
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => {
                          void handleOgImageUpload(e.target.files?.[0]);
                          e.currentTarget.value = '';
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSettingsForm({ ...settingsForm, og_image_url: '/og-crescent.png' })
                      }
                      className="min-h-[42px] border border-white/15 px-3 text-[11px] tracking-[0.12em] uppercase text-neutral-400 hover:border-[#CE777C] hover:text-[#D99A9D] whitespace-nowrap"
                    >
                      Reset
                    </button>
                  </div>
                  <p className="text-[11px] text-neutral-500">
                    Recommended 1200×630 JPG, PNG, or WEBP. Supports uploaded studio assets or external HTTPS URLs.
                  </p>
                </div>
              </div>

              {/* Live OpenGraph & Rendered Meta Tag Preview */}
              <div className="space-y-4 border border-white/15 bg-[#080808] p-6 lg:col-span-5">
                <p className="text-xs tracking-[0.16em] uppercase text-neutral-400">
                  Live Social Card &amp; HTML Head Preview
                </p>

                <div className="overflow-hidden border border-white/15 bg-black">
                  <div className="aspect-[1200/630] w-full bg-[#050505]">
                    <img
                      src={settingsForm.og_image_url || '/og-crescent.png'}
                      alt={settingsForm.site_title || 'CRESCENT | Moroccan Streetwear Brand'}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="space-y-1 border-t border-white/10 p-3.5">
                    <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-500 truncate">
                      crescentclub.ai.studio
                    </p>
                    <p className="text-sm font-semibold text-white truncate">
                      {settingsForm.site_title || 'CRESCENT | Moroccan Streetwear Brand'}
                    </p>
                    <p className="line-clamp-2 text-xs text-neutral-400">
                      {settingsForm.site_description ||
                        'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.'}
                    </p>
                  </div>
                </div>

                <div className="space-y-1.5 border border-white/10 bg-black p-3.5 font-mono text-[11px] text-neutral-400">
                  <div className="truncate">
                    <span className="text-neutral-500">&lt;title&gt;</span>
                    <span className="text-white">
                      {settingsForm.site_title || 'CRESCENT | Moroccan Streetwear Brand'}
                    </span>
                    <span className="text-neutral-500">&lt;/title&gt;</span>
                  </div>
                  <div className="truncate">
                    <span className="text-neutral-500">description: </span>
                    <span className="text-neutral-200">
                      {settingsForm.site_description ||
                        'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.'}
                    </span>
                  </div>
                  <div className="truncate">
                    <span className="text-neutral-500">og:image: </span>
                    <span className="text-neutral-200">
                      {settingsForm.og_image_url || '/og-crescent.png'}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Section 2: Whole Website Content & Social */}
            <div className="space-y-5 border border-white/15 bg-[#080808] p-6">
              <div className="border-b border-white/10 pb-3">
                <h2 className="text-xs tracking-[0.18em] uppercase text-[#D99A9D]">
                  Website Content, Branding &amp; Links
                </h2>
                <p className="mt-1 text-xs text-neutral-400">
                  Edit homepage hero labels, top announcement bar, footer house copy, and social links across the entire site.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Top Location Label
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={settingsForm.header_location_label}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, header_location_label: e.target.value })
                    }
                    placeholder="CRESCENT · Casablanca"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Homepage Enter CTA Label
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={settingsForm.homepage_cta_label}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, homepage_cta_label: e.target.value })
                    }
                    placeholder="ENTER"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Storefront Currency
                  </label>
                  <select
                    value={settingsForm.currency}
                    onChange={(e) => setSettingsForm({ ...settingsForm, currency: e.target.value })}
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  >
                    <option value="MAD">MAD (Moroccan Dirham)</option>
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Brand Tagline
                  </label>
                  <input
                    type="text"
                    maxLength={180}
                    value={settingsForm.brand_tagline}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, brand_tagline: e.target.value })
                    }
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Storefront Announcement Bar
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={settingsForm.announcement_text}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, announcement_text: e.target.value })
                    }
                    placeholder="Leave blank to hide announcement banner"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  Footer Brand Story
                </label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={settingsForm.footer_about_text}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, footer_about_text: e.target.value })
                  }
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Instagram Handle
                  </label>
                  <input
                    type="text"
                    maxLength={60}
                    value={settingsForm.instagram_handle}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, instagram_handle: e.target.value })
                    }
                    placeholder="@crescentclub12"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Instagram Profile URL
                  </label>
                  <input
                    type="url"
                    maxLength={300}
                    value={settingsForm.instagram_url}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, instagram_url: e.target.value })
                    }
                    placeholder="https://www.instagram.com/crescentclub12/"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-xs text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-6 border-t border-white/10 pt-4">
                <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.store_visible}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, store_visible: e.target.checked })
                    }
                    className="h-4 w-4 accent-[#B85C62]"
                  />
                  <span>Storefront Visible</span>
                </label>
                <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.allow_prelaunch_preview}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        allow_prelaunch_preview: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-[#B85C62]"
                  />
                  <span>Allow Storefront Access Before Countdown Ends</span>
                </label>
              </div>
            </div>

            {/* Section 3: Early Access Lock, Password & Page Copy */}
            <div className="space-y-5 border border-white/15 bg-[#080808] p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
                <div>
                  <h2 className="text-xs tracking-[0.18em] uppercase text-[#D99A9D]">
                    Early Access Controls &amp; Gate Copy
                  </h2>
                  <p className="mt-1 text-xs text-neutral-400">
                    Control Store Lock and Password Section visibility independently, plus drop countdown and landing copy.
                  </p>
                </div>
              </div>

              {/* Three Independent Early Access Controls */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {/* CONTROL 1 — STORE LOCK (ON/OFF) */}
                <div className="flex flex-col justify-between gap-4 border border-white/15 bg-black/75 p-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                        Store Lock
                      </span>
                      <span
                        className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                          settingsForm.early_access_enabled || settingsForm.store_password_enabled
                            ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                            : 'border-white/20 text-neutral-300'
                        }`}
                      >
                        {settingsForm.early_access_enabled || settingsForm.store_password_enabled
                          ? 'ON · Store Closed'
                          : 'OFF · Store Open'}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-neutral-400">
                      ON closes the public storefront (products, cart, checkout) behind the Early Access page. OFF reopens the full storefront. Admin &amp; Owner access stays active.
                    </p>
                  </div>
                  <div role="group" aria-label="Store Lock" className="grid grid-cols-2 border border-white/20 bg-black">
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetStoreLock(true)}
                      aria-pressed={Boolean(
                        settingsForm.early_access_enabled || settingsForm.store_password_enabled
                      )}
                      className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        settingsForm.early_access_enabled || settingsForm.store_password_enabled
                          ? 'bg-[#873D43] text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      ON
                    </button>
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetStoreLock(false)}
                      aria-pressed={
                        !settingsForm.early_access_enabled && !settingsForm.store_password_enabled
                      }
                      className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        !settingsForm.early_access_enabled && !settingsForm.store_password_enabled
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      OFF
                    </button>
                  </div>
                </div>

                {/* CONTROL 2 — SHOW PASSWORD SECTION (SHOW/HIDE) */}
                <div className="flex flex-col justify-between gap-4 border border-white/15 bg-black/75 p-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                        Show Password Section
                      </span>
                      <span
                        className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                          settingsForm.show_store_password_box !== false
                            ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                            : 'border-white/20 text-neutral-400'
                        }`}
                      >
                        {settingsForm.show_store_password_box !== false ? 'SHOW' : 'HIDE'}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-neutral-400">
                      SHOW displays &ldquo;Enter Store Password&rdquo; on the Early Access page. HIDE hides it from visitors without altering password verification, password delivery, or Store Lock.
                    </p>
                  </div>
                  <div
                    role="group"
                    aria-label="Show Password Section"
                    className="grid grid-cols-2 border border-white/20 bg-black"
                  >
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetPasswordSectionVisibility(true)}
                      aria-pressed={settingsForm.show_store_password_box !== false}
                      className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        settingsForm.show_store_password_box !== false
                          ? 'bg-[#873D43] text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      SHOW
                    </button>
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetPasswordSectionVisibility(false)}
                      aria-pressed={settingsForm.show_store_password_box === false}
                      className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        settingsForm.show_store_password_box === false
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      HIDE
                    </button>
                  </div>
                </div>

                {/* CONTROL 3 — SHOW STAY UPDATED SECTION (SHOW/HIDE) */}
                <div className="flex flex-col justify-between gap-4 border border-white/15 bg-black/75 p-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                        Show &ldquo;Stay Updated&rdquo; Section
                      </span>
                      <span
                        className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                          settingsForm.show_stay_updated_section !== false
                            ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                            : 'border-white/20 text-neutral-400'
                        }`}
                      >
                        {settingsForm.show_stay_updated_section !== false ? 'SHOW' : 'HIDE'}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-neutral-400">
                      SHOW displays the &ldquo;STAY UPDATED&rdquo; waitlist form on the landing page. HIDE hides it from visitors without deleting existing waitlist subscribers.
                    </p>
                  </div>
                  <div
                    role="group"
                    aria-label="Show Stay Updated Section"
                    className="grid grid-cols-2 border border-white/20 bg-black"
                  >
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetStayUpdatedVisibility(true)}
                      aria-pressed={settingsForm.show_stay_updated_section !== false}
                      className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        settingsForm.show_stay_updated_section !== false
                          ? 'bg-[#873D43] text-white'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      SHOW
                    </button>
                    <button
                      type="button"
                      disabled={savingLockControl !== null}
                      onClick={() => void handleSetStayUpdatedVisibility(false)}
                      aria-pressed={settingsForm.show_stay_updated_section === false}
                      className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                        settingsForm.show_stay_updated_section === false
                          ? 'bg-white text-black'
                          : 'text-neutral-400 hover:text-white'
                      }`}
                    >
                      HIDE
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-6">
                <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.store_password_enabled}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, store_password_enabled: e.target.checked })
                    }
                    className="h-4 w-4 accent-[#B85C62]"
                  />
                  <span>Require Password Even When Early Access Signup Is Off</span>
                </label>

                <label className="flex items-center gap-3 text-xs text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.show_countdown !== false}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, show_countdown: e.target.checked })
                    }
                    className="h-4 w-4 accent-[#B85C62]"
                  />
                  <span>Show Drop Countdown Timer</span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs tracking-[0.14em] uppercase text-neutral-400">
                      Early Access Password to Send
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateStorePassword}
                      className="inline-flex items-center gap-1 text-[10px] uppercase text-[#D99A9D] hover:text-white"
                    >
                      <Sparkles className="h-3 w-3" />
                      <span>Generate</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showStorePassword ? 'text' : 'password'}
                      value={storeAccessPassword}
                      onChange={(e) => setStoreAccessPassword(e.target.value)}
                      placeholder={
                        settingsForm.has_store_password ? 'Leave blank to keep current' : 'e.g. CRESCENT27'
                      }
                      className="w-full border border-white/20 bg-black px-3.5 py-2.5 pr-10 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowStorePassword(!showStorePassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                    >
                      {showStorePassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Launch Date &amp; Time ({settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE})
                  </label>
                  <input
                    type="datetime-local"
                    value={toDateTimeLocalValue(settingsForm.launch_date_iso)}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        launch_date_iso: fromDateTimeLocalValue(e.target.value),
                      })
                    }
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none [color-scheme:dark]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Password Email Lead Time
                  </label>
                  <select
                    value={String(settingsForm.password_delivery_offset_minutes ?? 60)}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        password_delivery_offset_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  >
                    <option value="60">1 hour before launch (Default)</option>
                    <option value="30">30 minutes before launch</option>
                    <option value="120">2 hours before launch</option>
                    <option value="180">3 hours before launch</option>
                    <option value="1440">24 hours before launch</option>
                    <option value="0">At exact launch time</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border border-white/10 bg-black/70 px-4 py-3 text-xs">
                <div className="space-y-1 font-mono text-[11px]">
                  <p className="text-neutral-300">
                    Launch:{' '}
                    <span className="text-white">
                      {formatCasablancaDateTime(
                        getTargetEpochMs(
                          settingsForm.launch_date_iso,
                          settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE
                        ),
                        settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE
                      )}
                    </span>
                  </p>
                  <p className="text-neutral-300">
                    Auto Password Email:{' '}
                    <span className="text-[#D99A9D]">
                      {formatCasablancaDateTime(
                        getScheduledDeliveryEpochMs(
                          settingsForm.launch_date_iso,
                          settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE,
                          settingsForm.password_delivery_offset_minutes ?? 60
                        ),
                        settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE
                      )}
                    </span>
                  </p>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsForm.auto_password_delivery_enabled !== false}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        auto_password_delivery_enabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-[#B85C62]"
                  />
                  <span>Auto-Send Passwords via Resend</span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Header Lock Label
                  </label>
                  <input
                    type="text"
                    maxLength={60}
                    value={settingsForm.early_access_badge}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, early_access_badge: e.target.value })
                    }
                    placeholder="Private Access"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Early Access Heading
                  </label>
                  <input
                    type="text"
                    maxLength={100}
                    value={settingsForm.early_access_heading}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, early_access_heading: e.target.value })
                    }
                    placeholder="Early Access Locked"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Notify Button Label
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={settingsForm.early_access_cta_label}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, early_access_cta_label: e.target.value })
                    }
                    placeholder="Notify Me"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  Custom Visitor Notice (optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={settingsForm.early_access_message}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, early_access_message: e.target.value })
                  }
                  placeholder="Optional message shown to visitors while the drop is locked..."
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[46px] border border-[#B85C62]/75 bg-[#873D43] px-7 py-3 text-xs font-semibold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                >
                  {busy ? 'Saving...' : 'Save Website, SEO & Early Access'}
                </button>
              </div>
            </div>
          </form>
        )}

        {/* TAB 5: STORE SETTINGS */}
        {activeTab === 'settings' && settingsForm && (
          <form onSubmit={handleSaveSettings} className="max-w-2xl space-y-6 border border-white/15 bg-[#080808] p-6 sm:p-8">
            <div>
              <h1 className="font-display text-3xl text-[#D99A9D]">Store Settings</h1>
              <p className="text-xs text-neutral-400">
                Control Early Access mode, storefront visibility, currency, optional drop password, and brand messaging.
              </p>
            </div>

            {/* CONTROL 1 — STORE LOCK (ON/OFF) */}
            <div className="space-y-4 border border-white/15 bg-black/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                  Store Lock
                </h2>
                <span
                  className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                    settingsForm.early_access_enabled || settingsForm.store_password_enabled
                      ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                      : 'border-white/20 text-neutral-300'
                  }`}
                >
                  {settingsForm.early_access_enabled || settingsForm.store_password_enabled
                    ? 'ON · Early Access Active'
                    : 'OFF · Public Storefront Open'}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                ON closes the public storefront (homepage, product pages, cart, checkout) and displays the Early Access page. OFF reopens the full public storefront. Admin &amp; Owner portals always stay accessible.
              </p>
              <div
                role="group"
                aria-label="Store Lock"
                className="grid max-w-xs grid-cols-2 border border-white/20 bg-black"
              >
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetStoreLock(true)}
                  aria-pressed={Boolean(
                    settingsForm.early_access_enabled || settingsForm.store_password_enabled
                  )}
                  className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    settingsForm.early_access_enabled || settingsForm.store_password_enabled
                      ? 'bg-[#873D43] text-white'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  ON
                </button>
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetStoreLock(false)}
                  aria-pressed={
                    !settingsForm.early_access_enabled && !settingsForm.store_password_enabled
                  }
                  className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    !settingsForm.early_access_enabled && !settingsForm.store_password_enabled
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  OFF
                </button>
              </div>
            </div>

            {/* CONTROL 2 — SHOW PASSWORD SECTION (SHOW/HIDE) */}
            <div className="space-y-4 border border-white/15 bg-black/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                  Show Password Section
                </h2>
                <span
                  className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                    settingsForm.show_store_password_box !== false
                      ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                      : 'border-white/20 text-neutral-400'
                  }`}
                >
                  {settingsForm.show_store_password_box !== false ? 'SHOW' : 'HIDE'}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                SHOW displays the &ldquo;Enter Store Password&rdquo; input, button, and instructions on the public Early Access page. HIDE removes them from public visitors without disabling password verification, password delivery, or changing Store Lock.
              </p>
              <div
                role="group"
                aria-label="Show Password Section"
                className="grid max-w-xs grid-cols-2 border border-white/20 bg-black"
              >
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetPasswordSectionVisibility(true)}
                  aria-pressed={settingsForm.show_store_password_box !== false}
                  className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    settingsForm.show_store_password_box !== false
                      ? 'bg-[#873D43] text-white'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  SHOW
                </button>
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetPasswordSectionVisibility(false)}
                  aria-pressed={settingsForm.show_store_password_box === false}
                  className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    settingsForm.show_store_password_box === false
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  HIDE
                </button>
              </div>
            </div>

            {/* CONTROL 3 — SHOW STAY UPDATED SECTION (SHOW/HIDE) */}
            <div className="space-y-4 border border-white/15 bg-black/70 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                  Show &ldquo;Stay Updated&rdquo; Section
                </h2>
                <span
                  className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                    settingsForm.show_stay_updated_section !== false
                      ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                      : 'border-white/20 text-neutral-400'
                  }`}
                >
                  {settingsForm.show_stay_updated_section !== false ? 'SHOW' : 'HIDE'}
                </span>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                SHOW displays the &ldquo;STAY UPDATED&rdquo; waitlist signup box on the Early Access and landing views. HIDE removes it from public visitors without deleting your waitlist subscribers.
              </p>
              <div
                role="group"
                aria-label="Show Stay Updated Section"
                className="grid max-w-xs grid-cols-2 border border-white/20 bg-black"
              >
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetStayUpdatedVisibility(true)}
                  aria-pressed={settingsForm.show_stay_updated_section !== false}
                  className={`min-h-[42px] px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    settingsForm.show_stay_updated_section !== false
                      ? 'bg-[#873D43] text-white'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  SHOW
                </button>
                <button
                  type="button"
                  disabled={savingLockControl !== null}
                  onClick={() => void handleSetStayUpdatedVisibility(false)}
                  aria-pressed={settingsForm.show_stay_updated_section === false}
                  className={`min-h-[42px] border-l border-white/20 px-4 text-xs font-semibold tracking-[0.16em] uppercase transition-colors disabled:opacity-50 ${
                    settingsForm.show_stay_updated_section === false
                      ? 'bg-white text-black'
                      : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  HIDE
                </button>
              </div>
            </div>

            <div className="space-y-3 border border-white/15 bg-black/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs tracking-[0.14em] uppercase text-white">
                  Drop Countdown Visibility
                </span>
                <span
                  className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                    settingsForm.show_countdown !== false
                      ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                      : 'border-white/20 text-neutral-400'
                  }`}
                >
                  {settingsForm.show_countdown !== false ? 'Countdown Visible' : 'Countdown Hidden'}
                </span>
              </div>
              <label className="flex items-center gap-3 text-xs text-neutral-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.show_countdown !== false}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, show_countdown: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#B85C62]"
                />
                <span>Show Countdown Timer on Early Access Page</span>
              </label>

              <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Launch Date &amp; Time ({settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE})
                  </label>
                  <input
                    type="datetime-local"
                    value={toDateTimeLocalValue(settingsForm.launch_date_iso)}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        launch_date_iso: fromDateTimeLocalValue(e.target.value),
                      })
                    }
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none [color-scheme:dark]"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Launch Timezone
                  </label>
                  <input
                    type="text"
                    value={settingsForm.launch_timezone}
                    onChange={(e) =>
                      setSettingsForm({ ...settingsForm, launch_timezone: e.target.value })
                    }
                    placeholder="Africa/Casablanca"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    Password Delivery Timing
                  </label>
                  <select
                    value={String(settingsForm.password_delivery_offset_minutes ?? 60)}
                    onChange={(e) =>
                      setSettingsForm({
                        ...settingsForm,
                        password_delivery_offset_minutes: Number(e.target.value),
                      })
                    }
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                  >
                    <option value="60">1 hour before launch (Default)</option>
                    <option value="30">30 minutes before launch</option>
                    <option value="120">2 hours before launch</option>
                    <option value="180">3 hours before launch</option>
                    <option value="1440">24 hours before launch</option>
                    <option value="0">At launch time</option>
                  </select>
                </div>

                <div className="flex flex-col justify-end gap-2">
                  <label className="flex min-h-[42px] items-center gap-3 border border-white/15 bg-black px-3.5 text-xs text-neutral-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settingsForm.auto_password_delivery_enabled !== false}
                      onChange={(e) =>
                        setSettingsForm({
                          ...settingsForm,
                          auto_password_delivery_enabled: e.target.checked,
                        })
                      }
                      className="h-4 w-4 accent-[#B85C62]"
                    />
                    <span>Enable Automatic Scheduled Password Delivery</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border border-white/10 bg-black/70 px-3.5 py-2.5 font-mono text-[11px] text-neutral-300">
                <span>
                  Scheduled Send:{' '}
                  <strong className="text-[#D99A9D]">
                    {formatCasablancaDateTime(
                      getScheduledDeliveryEpochMs(
                        settingsForm.launch_date_iso,
                        settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE,
                        settingsForm.password_delivery_offset_minutes ?? 60
                      ),
                      settingsForm.launch_timezone || DEFAULT_LAUNCH_TIMEZONE
                    )}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('subscribers')}
                  className="border border-[#B85C62]/50 px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[#D99A9D] hover:bg-[#873D43] hover:text-white"
                >
                  View Delivery Status
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  Default Currency
                </label>
                <select
                  value={settingsForm.currency}
                  onChange={(e) => setSettingsForm({ ...settingsForm, currency: e.target.value })}
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                >
                  <option value="MAD">MAD (Moroccan Dirham)</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  Brand Tagline
                </label>
                <input
                  type="text"
                  value={settingsForm.brand_tagline}
                  onChange={(e) => setSettingsForm({ ...settingsForm, brand_tagline: e.target.value })}
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                Top Announcement Bar (optional)
              </label>
              <input
                type="text"
                value={settingsForm.announcement_text}
                onChange={(e) => setSettingsForm({ ...settingsForm, announcement_text: e.target.value })}
                placeholder="Leave blank to hide announcement bar"
                className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
              />
            </div>

            <div className="space-y-4 border-t border-white/10 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs tracking-[0.16em] uppercase text-white">
                    Early Access Password Configuration
                  </h2>
                  <p className="mt-1 text-xs text-neutral-400">
                    Set or update the Early Access unlock password used for verification and scheduled delivery. Changing visibility above never removes this password.
                  </p>
                </div>
              </div>

              <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.store_password_enabled}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, store_password_enabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#B85C62]"
                />
                <span>Lock Storefront with Password Even When Early Access Form Is Off</span>
              </label>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs tracking-[0.14em] uppercase text-neutral-400">
                    {settingsForm.has_store_password
                      ? 'Early Access Password (used for store lock & automated emails)'
                      : 'Set Early Access Password'}
                  </label>
                  <button
                    type="button"
                    onClick={handleGenerateStorePassword}
                    className="inline-flex items-center gap-1 text-[10px] uppercase text-[#D99A9D] hover:text-white"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Generate</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showStorePassword ? 'text' : 'password'}
                    value={storeAccessPassword}
                    onChange={(e) => setStoreAccessPassword(e.target.value)}
                    placeholder="e.g. CRESCENT27"
                    className="w-full border border-white/20 bg-black px-3.5 py-2.5 pr-10 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStorePassword(!showStorePassword)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                  >
                    {showStorePassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {(settingsForm.early_access_enabled || settingsForm.store_password_enabled) &&
                  !settingsForm.has_store_password &&
                  !storeAccessPassword.trim() && (
                    <p className="mt-2 border border-white/15 bg-black/80 px-3 py-2 text-[11px] text-neutral-300">
                      No Early Access password is saved yet. The store will stay fully locked to public visitors until you enter a password above and click Save Settings.
                    </p>
                  )}
                {settingsForm.has_store_password &&
                  !settingsForm.has_deliverable_password &&
                  !storeAccessPassword.trim() && (
                    <p className="mt-2 border border-[#B85C62]/55 bg-[#57282D]/35 px-3 py-2 text-[11px] text-[#D99A9D]">
                      Your existing Early Access password was saved before automated email delivery was added. Re-enter and save your password above once so scheduled Resend emails can deliver it automatically.
                    </p>
                  )}
              </div>
            </div>

            <div className="space-y-4 border-t border-white/10 pt-5">
              <div>
                <h2 className="text-xs tracking-[0.16em] uppercase text-white">
                  Card Payment Gateway (NardoPay)
                </h2>
                <p className="mt-1 text-xs text-neutral-400">
                  Customers pay by Visa / Mastercard through NardoPay encrypted hosted checkout. CRESCENT sends the
                  exact order total with 0 fees added; note that NardoPay applies its own built-in buyer checkout fee
                  (17% for cards) directly on NardoPay&apos;s hosted payment page.
                </p>
              </div>

              <div className="space-y-2.5 border border-white/10 bg-black/60 p-4 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-neutral-300">
                  <span>NardoPay API Key (NARDOPAY_API_KEY)</span>
                  <span className={`font-mono uppercase ${paymentMethods.nardopayConfigured ? 'text-[#D99A9D]' : 'text-neutral-400'}`}>
                    {paymentMethods.nardopayConfigured ? 'Connected' : 'Not Configured'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-neutral-300">
                  <span>NardoPay Webhook Secret (NARDOPAY_WEBHOOK_SIGNING_SECRET)</span>
                  <span className={`font-mono uppercase ${paymentMethods.webhookConfigured ? 'text-[#D99A9D]' : 'text-neutral-400'}`}>
                    {paymentMethods.webhookConfigured ? 'Verified' : 'Not Configured'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-neutral-300">
                  <span>
                    Paid Order Confirmation Email (
                    {paymentMethods.emailProvider === 'resend'
                      ? 'Resend'
                      : paymentMethods.emailProvider === 'smtp'
                        ? 'SMTP'
                        : 'RESEND_API_KEY / SMTP'}
                    )
                  </span>
                  <span className={`font-mono uppercase ${paymentMethods.emailConfigured ? 'text-[#D99A9D]' : 'text-neutral-400'}`}>
                    {paymentMethods.emailConfigured ? 'Connected' : 'Not Configured'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2.5 text-neutral-300">
                  <span className="font-mono text-[10px] text-neutral-400 break-all">
                    Webhook URL: {window.location.origin}/api/payments/nardopay/webhook
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(
                        `${window.location.origin}/api/payments/nardopay/webhook`
                      );
                      notify('Copied NardoPay webhook URL.');
                    }}
                    className="inline-flex items-center gap-1 border border-white/20 px-2.5 py-1 text-[10px] tracking-[0.12em] uppercase text-white hover:border-[#CE777C] hover:text-[#D99A9D]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>Copy</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-4 border-t border-white/10 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs tracking-[0.16em] uppercase text-[#D99A9D]">
                    WhatsApp Ordering
                  </h2>
                  <p className="mt-1 text-xs text-neutral-400">
                    Allow customers to place and send orders directly to your CRESCENT WhatsApp Business number.
                  </p>
                </div>
                <span
                  className={`border px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                    settingsForm.whatsapp_ordering_enabled && settingsForm.whatsapp_number.replace(/\D/g, '').length >= 7
                      ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D]'
                      : 'border-white/20 text-neutral-400'
                  }`}
                >
                  {!settingsForm.whatsapp_ordering_enabled
                    ? 'Disabled'
                    : settingsForm.whatsapp_number.replace(/\D/g, '').length >= 7
                      ? 'Active'
                      : 'Number Needed'}
                </span>
              </div>

              <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.whatsapp_ordering_enabled}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, whatsapp_ordering_enabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#B85C62]"
                />
                <span>Enable Ordering via WhatsApp on Product Pages &amp; Checkout</span>
              </label>

              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  WhatsApp Business Number (International code required, no leading 0)
                </label>
                <input
                  type="tel"
                  inputMode="tel"
                  value={settingsForm.whatsapp_number}
                  onChange={(e) =>
                    setSettingsForm({ ...settingsForm, whatsapp_number: e.target.value })
                  }
                  placeholder="+212 612 345 678"
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                />
                <p className="mt-1.5 text-[11px] text-neutral-500">
                  Use international format such as +212 612 345 678 (do not start with 06...) so WhatsApp links open
                  cleanly on mobile and desktop.
                </p>
              </div>
            </div>

            <div className="space-y-3 border-t border-white/10 pt-4">
              <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.store_visible}
                  onChange={(e) => setSettingsForm({ ...settingsForm, store_visible: e.target.checked })}
                  className="h-4 w-4 accent-[#B85C62]"
                />
                <span>Storefront Visible</span>
              </label>
              <label className="flex items-center gap-3 text-xs text-neutral-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsForm.allow_prelaunch_preview}
                  onChange={(e) => setSettingsForm({ ...settingsForm, allow_prelaunch_preview: e.target.checked })}
                  className="h-4 w-4 accent-[#B85C62]"
                />
                <span>Allow Storefront Access Before Countdown Ends</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={busy}
              className="min-h-[46px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-semibold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
            >
              {busy ? 'Saving...' : 'Save Settings'}
            </button>
          </form>
        )}

        {activeTab === 'settings' && (
          <form
            onSubmit={handleChangeAdminPasscode}
            className="mt-8 max-w-2xl space-y-5 border border-white/15 bg-[#080808] p-6 sm:p-8"
          >
            <div>
              <h2 className="font-display text-2xl text-[#D99A9D]">Owner Portal Credentials</h2>
              <p className="mt-1 text-xs text-neutral-400">
                Update the email address and password used to access this admin dashboard.
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                Owner Email
              </label>
              <input
                type="email"
                value={newAdminEmail}
                onChange={(e) => setNewAdminEmail(e.target.value)}
                placeholder="owner@crescent.studio"
                className="w-full border border-white/20 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  Current Password
                </label>
                <input
                  type="password"
                  required
                  value={currentAdminPasscode}
                  onChange={(e) => setCurrentAdminPasscode(e.target.value)}
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-neutral-400">
                  New Password (optional, min 8 chars)
                </label>
                <input
                  type="password"
                  minLength={8}
                  value={newAdminPasscode}
                  onChange={(e) => setNewAdminPasscode(e.target.value)}
                  placeholder="Leave blank to keep password"
                  className="w-full border border-white/20 bg-black px-3.5 py-2.5 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={updatingPasscode}
              className="min-h-[44px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-2.5 text-xs font-semibold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
            >
              {updatingPasscode ? 'Updating...' : 'Update Owner Credentials'}
            </button>
          </form>
        )}
      </main>
      <ReceiptModal order={receiptOrder} onClose={() => setReceiptOrder(null)} />
    </div>
  );
};
