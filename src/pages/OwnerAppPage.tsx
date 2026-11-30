import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Mail,
  Package,
  Play,
  Plus,
  Printer,
  Receipt as ReceiptIcon,
  RefreshCw,
  Share,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import { CrescentLogo3D } from '../components/CrescentLogo3D';
import { EarlyAccessDeliveryManager } from '../components/EarlyAccessDeliveryManager';
import { ReceiptModal } from '../components/ReceiptModal';
import {
  createEmptySizeGuideTemplate,
  SizeGuideEditor,
} from '../components/SizeGuideEditor';
import { WaitlistManager } from '../components/WaitlistManager';
import { useCrescent } from '../context/CrescentContext';
import {
  disableOwnerPushNotifications,
  enableOwnerPushNotifications,
  ensureOwnerServiceWorkerRegistered,
  getBrowserPushSubscription,
  getOwnerServiceWorkerStatus,
  isPushSupported,
  syncExistingBrowserPushSubscription,
  useOnlineStatus,
  useOwnerWebSocket,
  usePWAInstall,
  type OwnerServiceWorkerStatus,
  type OwnerWsEvent,
} from '../hooks/useOwnerPWA';
import { apiRequest, formatMoney, formatOrderStatusLabel } from '../lib/api';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  ORDER_SOUND_PRESETS,
  hasPlayedOrderChime,
  loadOrderSoundSettings,
  markOrderChimePlayed,
  playOrderArrivalSound,
  saveOrderSoundSettings,
  unlockOrderAudio,
  type OrderSoundPresetId,
  type OrderSoundSettings,
} from '../lib/orderAudio';
import { upsertAdminOrderTracking } from '../lib/orderTracking';
import { downloadOrderReceiptPdf } from '../lib/receiptPdf';
import { findCollectionPreset, slugifyCollection } from '../lib/seo';
import type {
  AdminCategorySummary,
  Order,
  OrderStatus,
  Product,
  SizeGuideRow,
} from '../types/crescent';
import { AdminLoginPage } from './AdminLoginPage';

function formatOrderSourceLabel(orderSource?: string | null): string {
  const normalized = (orderSource || '').trim().toLowerCase();
  if (!normalized) return 'Direct';
  if (normalized === 'whatsapp') return 'WhatsApp';
  if (normalized === 'website') return 'Website';
  if (normalized === 'instagram') return 'Instagram';
  if (normalized === 'pop_up' || normalized === 'popup') return 'Pop-Up';
  if (normalized === 'manual') return 'Manual';
  return normalized
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatOrderTotalDH(total: number, currency = 'MAD'): string {
  const formatted = Number(total).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const cur = (currency || 'MAD').trim().toUpperCase();
  return cur === 'MAD' || cur === 'DH' ? `${formatted} DH` : `${formatted} ${cur}`;
}

function formatOrderReceivedTime(isoString?: string): string {
  const d = isoString ? new Date(isoString) : new Date();
  if (Number.isNaN(d.getTime())) return 'Just now';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

type OwnerAppTab = 'orders' | 'products' | 'waitlist' | 'early-access' | 'alerts';
type OwnerOrderFilter =
  | 'all'
  | 'awaiting_verification'
  | 'pending'
  | 'confirmed'
  | 'declined'
  | 'shipped'
  | 'delivered'
  | 'paid';

interface PushSubscriptionRecord {
  id: string;
  deviceLabel: string;
  endpointHost: string;
  createdAt: string;
  updatedAt: string;
}

interface PushDiagnostics {
  envPublicKeySet: boolean;
  envPrivateKeySet: boolean;
  envSubjectSet: boolean;
  envStatus: 'valid' | 'unset' | 'invalid';
  envError: string | null;
  keySource: 'env' | 'database' | 'database-fallback' | 'error';
  vapidSubject: string;
  vapidKeysMatch: boolean;
  publicKeyPrefix: string;
  error: string | null;
  subscriptionCount: number;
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

interface OrderShippingDraft {
  internalCostInput: string;
  carrier: string;
  trackingNumber: string;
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

export const OwnerAppPage: React.FC = () => {
  const {
    ownerToken,
    ownerEmail,
    logoutOwner,
    navigate,
    refreshConfig,
    refreshProducts,
    routeSearch,
  } = useCrescent();

  const [activeTab, setActiveTab] = useState<OwnerAppTab>('orders');
  const [orderFilter, setOrderFilter] = useState<OwnerOrderFilter>('all');
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categoriesList, setCategoriesList] = useState<AdminCategorySummary[]>([]);
  const [togglingCategorySlug, setTogglingCategorySlug] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<PushSubscriptionRecord[]>([]);
  const [earlyAccessRefreshSignal, setEarlyAccessRefreshSignal] = useState(0);

  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [verifyingOrderId, setVerifyingOrderId] = useState<string | null>(null);
  const [shippingDrafts, setShippingDrafts] = useState<Record<string, OrderShippingDraft>>({});
  const [savingShippingId, setSavingShippingId] = useState<string | null>(null);

  const [draft, setDraft] = useState<ProductDraft>(EMPTY_DRAFT);
  const [showProductForm, setShowProductForm] = useState(false);
  const [uploadingField, setUploadingField] = useState<'front' | 'back' | null>(null);
  const [busy, setBusy] = useState(false);

  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showIOSInstallGuide, setShowIOSInstallGuide] = useState(false);

  const [pushSubscribedHere, setPushSubscribedHere] = useState(false);
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const [pushBusy, setPushBusy] = useState(false);
  const [swStatus, setSwStatus] = useState<OwnerServiceWorkerStatus>({
    supported: true,
    registered: false,
    active: false,
    state: 'none',
    scope: '',
  });
  const [pushDiag, setPushDiag] = useState<PushDiagnostics | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => auth.currentUser);
  const orderRowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [soundSettings, setSoundSettings] = useState<OrderSoundSettings>(() =>
    loadOrderSoundSettings()
  );
  const soundSettingsRef = useRef<OrderSoundSettings>(soundSettings);
  soundSettingsRef.current = soundSettings;
  const [audioUnlocked, setAudioUnlocked] = useState(false);

  const [newOrderAlerts, setNewOrderAlerts] = useState<Order[]>([]);
  const [newlyArrivedIds, setNewlyArrivedIds] = useState<Record<string, boolean>>({});
  const seenOrderIdsRef = useRef<Set<string>>(new Set());
  const initialOrdersLoadedRef = useRef(false);
  const alertTimersRef = useRef<Record<string, number>>({});

  const isOnline = useOnlineStatus();
  const { isInstalled, isIOS, canPromptNativeInstall, promptInstall } = usePWAInstall();

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setFirebaseUser(u));
    return () => unsub();
  }, []);

  // Unlock Web Audio playback cleanly on first owner gesture
  useEffect(() => {
    if (typeof window === 'undefined' || audioUnlocked) return;
    let active = true;
    const handleUnlock = () => {
      void unlockOrderAudio().then((ok) => {
        if (ok && active) {
          setAudioUnlocked(true);
        }
      });
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });
    window.addEventListener('touchstart', handleUnlock, { passive: true });
    return () => {
      active = false;
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
      window.removeEventListener('touchstart', handleUnlock);
    };
  }, [audioUnlocked]);

  useEffect(() => {
    return () => {
      Object.values(alertTimersRef.current).forEach((timerId) => window.clearTimeout(timerId));
      alertTimersRef.current = {};
    };
  }, []);

  const isFirestoreAdminConnected = Boolean(
    firebaseUser?.email?.toLowerCase() === 'zaynmikey44@gmail.com' && firebaseUser.emailVerified
  );

  // Register scoped Service Worker on /owner even before login so PWA installability activates immediately
  useEffect(() => {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      void ensureOwnerServiceWorkerRegistered()
        .then(() => getOwnerServiceWorkerStatus())
        .then((status) => setSwStatus(status))
        .catch(() => {});
    }
  }, []);

  // Refresh push subscription & Service Worker status when authenticated
  const refreshPushStatus = useCallback(async () => {
    const currentSw = await getOwnerServiceWorkerStatus().catch(() => ({
      supported: false,
      registered: false,
      active: false,
      state: 'unsupported' as const,
      scope: '',
    }));
    setSwStatus(currentSw);

    if (!isPushSupported()) {
      setPushPermission('unsupported');
      setPushSubscribedHere(false);
      return;
    }
    setPushPermission(Notification.permission);
    try {
      const sub = await getBrowserPushSubscription();
      setPushSubscribedHere(Boolean(sub));
    } catch {
      setPushSubscribedHere(false);
    }
  }, []);

  const syncShippingDraftsFromOrders = useCallback((loaded: Order[]) => {
    setShippingDrafts((prev) => {
      const next: Record<string, OrderShippingDraft> = {};
      for (const o of loaded) {
        next[o.id] = prev[o.id] || {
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
  }, []);

  const dismissOrderAlert = useCallback((orderId: string) => {
    if (alertTimersRef.current[orderId]) {
      window.clearTimeout(alertTimersRef.current[orderId]);
      delete alertTimersRef.current[orderId];
    }
    setNewOrderAlerts((prev) => prev.filter((o) => o.id !== orderId));
  }, []);

  const triggerOrderArrival = useCallback(
    (created: Order) => {
      if (!created?.id) return;
      if (seenOrderIdsRef.current.has(created.id)) {
        return;
      }
      seenOrderIdsRef.current.add(created.id);

      // Strictly play sound at most once per order ID
      if (!hasPlayedOrderChime(created.id)) {
        markOrderChimePlayed(created.id);
        const s = soundSettingsRef.current;
        void playOrderArrivalSound({
          preset: s.preset,
          volume: s.muted ? 0 : s.volume,
        });
      }

      setNewOrderAlerts((prev) => {
        if (prev.some((o) => o.id === created.id)) return prev;
        return [created, ...prev].slice(0, 3);
      });

      if (alertTimersRef.current[created.id]) {
        window.clearTimeout(alertTimersRef.current[created.id]);
      }
      alertTimersRef.current[created.id] = window.setTimeout(() => {
        dismissOrderAlert(created.id);
      }, 18000);

      setNewlyArrivedIds((prev) => ({ ...prev, [created.id]: true }));
      window.setTimeout(() => {
        setNewlyArrivedIds((prev) => {
          if (!prev[created.id]) return prev;
          const next = { ...prev };
          delete next[created.id];
          return next;
        });
      }, 9000);
    },
    [dismissOrderAlert]
  );

  const loadAll = useCallback(async () => {
    if (!ownerToken) return;
    try {
      const [ordRes, prodRes, catRes, subRes, diagRes] = await Promise.all([
        apiRequest<{ orders: Order[] }>('/api/admin/orders', { token: ownerToken }),
        apiRequest<{ products: Product[] }>('/api/admin/products', { token: ownerToken }),
        apiRequest<{ categories: AdminCategorySummary[] }>('/api/admin/categories', {
          token: ownerToken,
        }),
        apiRequest<{ subscriptions: PushSubscriptionRecord[] }>('/api/owner/push/subscriptions', {
          token: ownerToken,
        }),
        apiRequest<PushDiagnostics>('/api/owner/push/diagnostics', { token: ownerToken }),
      ]);
      const loadedOrders = ordRes.orders || [];

      if (!initialOrdersLoadedRef.current) {
        // Seed existing historical orders silently on initial mount so they never chime
        for (const o of loadedOrders) {
          seenOrderIdsRef.current.add(o.id);
        }
        initialOrdersLoadedRef.current = true;
      } else {
        // On reconnect/refresh, only alert on very recent unseen orders (< 5 min old)
        const nowMs = Date.now();
        for (const o of loadedOrders) {
          if (!seenOrderIdsRef.current.has(o.id)) {
            const ageMs = nowMs - new Date(o.created_at).getTime();
            if (!hasPlayedOrderChime(o.id) && Number.isFinite(ageMs) && ageMs >= -30000 && ageMs < 5 * 60 * 1000) {
              triggerOrderArrival(o);
            } else {
              seenOrderIdsRef.current.add(o.id);
            }
          }
        }
      }

      setOrders(loadedOrders);
      syncShippingDraftsFromOrders(loadedOrders);
      setProducts(prodRes.products || []);
      setCategoriesList(catRes.categories || []);
      let loadedSubs = subRes.subscriptions || [];
      setPushDiag(diagRes);

      // If browser already holds a matching PushSubscription that is missing from DB, auto-sync it
      if (loadedSubs.length === 0) {
        const synced = await syncExistingBrowserPushSubscription(ownerToken).catch(() => false);
        if (synced) {
          const refreshed = await apiRequest<{ subscriptions: PushSubscriptionRecord[] }>(
            '/api/owner/push/subscriptions',
            { token: ownerToken }
          );
          loadedSubs = refreshed.subscriptions || [];
          const refreshedDiag = await apiRequest<PushDiagnostics>('/api/owner/push/diagnostics', {
            token: ownerToken,
          });
          setPushDiag(refreshedDiag);
        }
      }
      setSubscriptions(loadedSubs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to sync owner data.');
    }
  }, [ownerToken, syncShippingDraftsFromOrders, triggerOrderArrival]);

  useEffect(() => {
    if (!ownerToken) {
      initialOrdersLoadedRef.current = false;
      seenOrderIdsRef.current.clear();
      return;
    }
    void loadAll();
    void refreshPushStatus();
  }, [ownerToken, loadAll, refreshPushStatus]);

  // Deep-link handling (?orderId=... and Service Worker notification click message)
  const focusOrderById = useCallback((targetOrderId: string) => {
    if (!targetOrderId) return;
    setActiveTab('orders');
    setOrderFilter('all');
    setExpandedOrderId(targetOrderId);
    window.setTimeout(() => {
      const node = orderRowRefs.current[targetOrderId];
      node?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 150);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(routeSearch);
    const qOrderId = params.get('orderId');
    if (qOrderId && ownerToken) {
      focusOrderById(qOrderId);
    }
  }, [routeSearch, ownerToken, focusOrderById]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; orderId?: string } | null;
      if (data?.type === 'OPEN_ORDER' && data.orderId) {
        focusOrderById(data.orderId);
        void loadAll();
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, [focusOrderById, loadAll]);

  const notify = (msg: string) => {
    setErrorMsg(null);
    setFeedback(msg);
    window.setTimeout(() => setFeedback(null), 3200);
  };

  // Real-time WebSocket cross-device sync
  const handleWsEvent = useCallback(
    (evt: OwnerWsEvent) => {
      if (evt.type === 'order:created' && evt.order) {
        const created = evt.order as Order;
        setOrders((prev) => {
          if (prev.some((o) => o.id === created.id)) return prev;
          return [created, ...prev];
        });
        setShippingDrafts((prev) => ({
          ...prev,
          [created.id]: {
            internalCostInput:
              created.internal_shipping_cost !== null && created.internal_shipping_cost !== undefined
                ? String(created.internal_shipping_cost)
                : '',
            carrier: created.shipping_carrier || '',
            trackingNumber: created.tracking_number || '',
          },
        }));
        triggerOrderArrival(created);
      } else if (evt.type === 'order:updated' && evt.order) {
        // Ordinary order updates update state only; never chime or fire NEW ORDER toast
        const updated = evt.order as Order;
        seenOrderIdsRef.current.add(updated.id);
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === updated.id);
          return exists
            ? prev.map((o) => (o.id === updated.id ? updated : o))
            : [updated, ...prev];
        });
      } else if (evt.type === 'product:updated' && evt.product) {
        const updatedProd = evt.product as Product;
        setProducts((prev) => {
          const exists = prev.some((p) => p.id === updatedProd.id);
          const next = exists
            ? prev.map((p) => (p.id === updatedProd.id ? updatedProd : p))
            : [...prev, updatedProd];
          return next.sort((a, b) => a.sort_order - b.sort_order);
        });
      } else if (evt.type === 'product:deleted' && evt.productId) {
        setProducts((prev) => prev.filter((p) => p.id !== evt.productId));
      } else if (evt.type === 'categories:updated') {
        if (ownerToken) {
          void apiRequest<{ categories: AdminCategorySummary[] }>('/api/admin/categories', {
            token: ownerToken,
          })
            .then((catRes) => setCategoriesList(catRes.categories || []))
            .catch(() => {});
        }
        void refreshConfig();
        void refreshProducts();
      } else if (evt.type === 'early-access:updated') {
        setEarlyAccessRefreshSignal((prev) => prev + 1);
      }
    },
    [triggerOrderArrival, ownerToken, refreshConfig, refreshProducts]
  );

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
          ? `Category "${cat.name}" is now visible on the storefront.`
          : `Category "${cat.name}" is hidden from the storefront. All ${cat.product_count} item(s) remain saved.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to toggle category visibility.');
    } finally {
      setTogglingCategorySlug(null);
    }
  };

  const updateSoundSettings = useCallback((patch: Partial<OrderSoundSettings>) => {
    setSoundSettings((prev) => {
      const next: OrderSoundSettings = {
        ...prev,
        ...patch,
      };
      soundSettingsRef.current = next;
      saveOrderSoundSettings(next);
      return next;
    });
  }, []);

  const handlePreviewSound = useCallback(async () => {
    const unlocked = await unlockOrderAudio();
    if (unlocked) setAudioUnlocked(true);
    const s = soundSettingsRef.current;
    const presetToPlay: OrderSoundPresetId =
      s.preset === 'silent' ? 'crescent-chime' : s.preset;
    const volumeToPlay = s.volume <= 0.05 ? 0.85 : s.volume;
    const played = await playOrderArrivalSound({
      preset: presetToPlay,
      volume: volumeToPlay,
      ignoreMute: true,
    });
    if (played) {
      setAudioUnlocked(true);
    }
  }, []);

  const wsStatus = useOwnerWebSocket({
    token: ownerToken,
    enabled: Boolean(ownerToken),
    onEvent: handleWsEvent,
    onReconnect: loadAll,
  });

  const handleInstallClick = async () => {
    if (canPromptNativeInstall) {
      const outcome = await promptInstall();
      if (outcome === 'accepted') {
        notify('CRESCENT OWNER installed to your device.');
      }
      return;
    }
    setShowIOSInstallGuide(true);
  };

  const handleEnablePush = async () => {
    if (!ownerToken) return;
    setPushBusy(true);
    setErrorMsg(null);
    try {
      await enableOwnerPushNotifications(ownerToken);
      await refreshPushStatus();
      await loadAll();
      notify('Push alerts enabled on this device.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to enable push notifications.');
      await refreshPushStatus();
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    if (!ownerToken) return;
    setPushBusy(true);
    setErrorMsg(null);
    try {
      await disableOwnerPushNotifications(ownerToken);
      await refreshPushStatus();
      await loadAll();
      notify('Push alerts disabled for this device.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to disable push notifications.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendTestPush = async () => {
    if (!ownerToken) return;
    setPushBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        sent: number;
        failed: number;
        removed: number;
        totalSubscriptions: number;
        errors?: Array<{ deviceLabel: string; endpointHost: string; statusCode: number; message: string }>;
      }>('/api/owner/push/test', {
        method: 'POST',
        token: ownerToken,
      });
      if (res.sent > 0) {
        notify(`Test notification sent to ${res.sent} registered device(s).`);
      } else if (res.totalSubscriptions === 0) {
        setErrorMsg(
          'No registered push subscriptions exist in the database yet. Tap "Enable Push Notifications" on this device (or inside your iPhone Home Screen CRESCENT OWNER app) first.'
        );
      } else if (res.errors && res.errors.length > 0) {
        const first = res.errors[0];
        setErrorMsg(
          `Push delivery failed (${first.endpointHost} ${first.statusCode || 'ERR'}): ${first.message}`
        );
      } else {
        setErrorMsg('No devices received the test notification.');
      }
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send test notification.');
    } finally {
      setPushBusy(false);
    }
  };

  const handleRemoveSubscription = async (subId: string) => {
    if (!ownerToken) return;
    try {
      await apiRequest(`/api/owner/push/subscriptions/${subId}`, {
        method: 'DELETE',
        token: ownerToken,
      });
      await loadAll();
      await refreshPushStatus();
      notify('Device removed.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove device.');
    }
  };

  const handleConnectFirestore = async () => {
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      if (cred.user.email?.toLowerCase() !== 'zaynmikey44@gmail.com') {
        setErrorMsg('Sign in with zaynmikey44@gmail.com for Firestore order sync.');
        return;
      }
      notify('Firestore customer tracking connected.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to connect Google session.');
    }
  };

  const syncOrderTrackingIfConnected = async (updatedOrder: Order) => {
    if (!updatedOrder.customer_id || !isFirestoreAdminConnected) return;
    try {
      const noteParts: string[] = [];
      if (updatedOrder.shipping_carrier) noteParts.push(`Carrier: ${updatedOrder.shipping_carrier}`);
      if (updatedOrder.tracking_number) noteParts.push(`Tracking #: ${updatedOrder.tracking_number}`);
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
        trackingNote: noteParts.join(' · ').slice(0, 240),
        items: updatedOrder.items,
      });
    } catch (err) {
      console.error('Firestore owner sync error:', err);
    }
  };

  const handleOrderStatusChange = async (order: Order, nextStatus: OrderStatus) => {
    if (!ownerToken) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order: Order }>(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: { order_status: nextStatus },
      });
      if (res.order) {
        setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
        await syncOrderTrackingIfConnected(res.order);
      }
      notify(`Order ${order.order_number} marked ${nextStatus}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update order status.');
    }
  };

  const handleConfirmWhatsAppPayment = async (order: Order) => {
    if (!ownerToken) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order: Order }>(`/api/admin/orders/${order.id}`, {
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
      if (res.order) {
        setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
        await syncOrderTrackingIfConnected(res.order);
      }
      notify(`Payment confirmed for ${order.order_number}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to confirm payment.');
    }
  };

  const handleVerifyWhatsAppOrder = async (order: Order, recalculate = false) => {
    if (!ownerToken) return;
    setVerifyingOrderId(order.id);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        order: Order;
        livePricing?: { total: number; matchesStoredTotal: boolean };
      }>(`/api/admin/orders/${order.id}/verify-whatsapp`, {
        method: 'POST',
        token: ownerToken,
        body: {
          action: recalculate ? 'recalculate_and_confirm' : 'confirm_order',
          mark_paid: false,
        },
      });
      if (res.order) {
        setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
        await syncOrderTrackingIfConnected(res.order);
      }
      notify(
        recalculate
          ? `Recalculated live DB prices and confirmed order ${order.order_number} (payment still pending).`
          : `Verified DB pricing and confirmed order ${order.order_number} (payment still pending).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to verify order against database.');
    } finally {
      setVerifyingOrderId(null);
    }
  };

  const handleSaveOrderShipping = async (order: Order) => {
    if (!ownerToken) return;
    const sd = shippingDrafts[order.id];
    if (!sd) return;
    const rawCost = sd.internalCostInput.trim();
    const parsedCost = rawCost === '' ? null : Number(rawCost);
    if (parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      setErrorMsg('Shipping cost must be a non-negative number.');
      return;
    }

    setSavingShippingId(order.id);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ order: Order }>(`/api/admin/orders/${order.id}`, {
        method: 'PATCH',
        token: ownerToken,
        body: {
          internal_shipping_cost: parsedCost,
          shipping_carrier: sd.carrier.trim(),
          tracking_number: sd.trackingNumber.trim(),
        },
      });
      if (res.order) {
        setOrders((prev) => prev.map((o) => (o.id === res.order.id ? res.order : o)));
        await syncOrderTrackingIfConnected(res.order);
      }
      notify(`Saved shipping info for ${order.order_number}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save shipping details.');
    } finally {
      setSavingShippingId(null);
    }
  };

  const handleImageUpload = async (field: 'front' | 'back', file: File | undefined) => {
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

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerToken) return;
    setBusy(true);
    setErrorMsg(null);

    const parsedSizes = draft.sizesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const compareRaw = draft.compare_at_price.trim();
    const compareVal = compareRaw === '' ? null : Number(compareRaw);
    if (compareVal !== null && (!Number.isFinite(compareVal) || compareVal < 0)) {
      setBusy(false);
      setErrorMsg('Original price must be a non-negative number.');
      return;
    }

    const payload = {
      name: draft.name,
      category: draft.category || 'Apparel',
      price: Number(draft.price),
      compare_at_price: compareVal,
      show_compare_at_price: Boolean(
        draft.show_compare_at_price && compareVal !== null && compareVal > Number(draft.price)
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
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save product.');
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

  const handleQuickProductPatch = async (id: string, patch: Partial<Product>) => {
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
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update product.');
    }
  };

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
    if (orderFilter === 'paid') {
      return orders.filter((o) => o.payment_status === 'paid');
    }
    return orders.filter((o) => o.order_status === orderFilter);
  }, [orders, orderFilter]);

  if (!ownerToken) {
    return <AdminLoginPage />;
  }

  return (
    <div className="min-h-screen bg-black text-white pb-24 sm:pb-10">
      {/* Top Sticky App Bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-black/95 px-4 py-3 sm:px-6 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              aria-label="CRESCENT OWNER Home"
              className="shrink-0"
            >
              <CrescentLogo3D size="sm" interactive={false} />
            </button>
            <div className="border-l border-white/15 pl-3 min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold tracking-[0.18em] uppercase text-white">
                  CRESCENT OWNER
                </span>
                <span
                  className="inline-flex items-center gap-1 border border-[#B85C62]/40 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.12em] text-[#D99A9D]"
                  title={
                    !isOnline
                      ? 'Offline'
                      : wsStatus === 'connected'
                        ? 'Real-time cross-device sync connected'
                        : 'Connecting live sync'
                  }
                >
                  {!isOnline ? (
                    <WifiOff className="h-2.5 w-2.5 text-neutral-400" />
                  ) : (
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        wsStatus === 'connected' ? 'bg-[#CE777C]' : 'bg-neutral-500 animate-pulse'
                      }`}
                    />
                  )}
                  <span className="hidden xs:inline">
                    {!isOnline
                      ? 'Offline'
                      : wsStatus === 'connected'
                        ? 'Live'
                        : 'Sync'}
                  </span>
                </span>
              </div>
              <p className="truncate font-mono text-[10px] text-[#BDBDBD]">{ownerEmail}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isInstalled && (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3 py-1.5 text-[10px] sm:text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Install App</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadAll()}
              aria-label="Refresh Orders"
              className="flex h-[38px] w-[38px] items-center justify-center border border-white/20 text-neutral-200 hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className="hidden sm:inline-flex min-h-[38px] items-center border border-white/20 px-3 py-1.5 text-[10px] tracking-[0.14em] uppercase text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              Full Admin
            </button>
            <button
              type="button"
              onClick={logoutOwner}
              aria-label="Logout"
              className="flex h-[38px] w-[38px] items-center justify-center border border-white/20 text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </header>

      {/* Offline Status Banner */}
      {!isOnline && (
        <div className="border-b border-[#B85C62]/40 bg-[#121212] px-4 py-2.5 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-[#D99A9D]">
          Offline Mode — Reconnecting when network returns
        </div>
      )}

      {/* Desktop Top Navigation Tabs */}
      <nav
        aria-label="CRESCENT OWNER sections"
        className="hidden sm:block border-b border-white/10 bg-[#050505]"
      >
        <div className="mx-auto flex max-w-5xl items-center gap-2 px-6 py-3">
          {(
            [
              { id: 'orders', label: `Orders (${orderCounts.pending} Pending)` },
              { id: 'products', label: `Products & Prices (${products.length})` },
              { id: 'waitlist', label: 'Waitlist' },
              { id: 'early-access', label: 'Early Access' },
              {
                id: 'alerts',
                label: `Alerts & Devices (${subscriptions.length})`,
              },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`min-h-[38px] px-4 py-1.5 text-xs tracking-[0.14em] uppercase transition-colors ${
                activeTab === t.id
                  ? 'border border-[#CE777C]/60 bg-[#873D43] text-white font-semibold'
                  : 'border border-white/15 text-[#BDBDBD] hover:border-[#B85C62]/70 hover:text-[#D99A9D]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>

      {/* Main Content */}
      <main className="mx-auto max-w-5xl px-4 py-5 sm:px-6 sm:py-8 space-y-6">
        {feedback && (
          <div className="border border-[#B85C62]/60 bg-[#57282D]/50 px-4 py-3 text-xs text-[#D99A9D]">
            {feedback}
          </div>
        )}
        {errorMsg && (
          <div className="border border-[#B85C62] bg-[#57282D]/70 px-4 py-3 text-xs text-white">
            {errorMsg}
          </div>
        )}

        {/* TAB 1: ORDERS */}
        {activeTab === 'orders' && (
          <section className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl text-[#D99A9D]">Live Orders</h1>
                <p className="text-xs text-[#BDBDBD]">
                  Real-time sync across phone and laptop. Accept, decline, or confirm WhatsApp payments.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void unlockOrderAudio().then((ok) => {
                      if (ok) setAudioUnlocked(true);
                    });
                    updateSoundSettings({ muted: !soundSettings.muted });
                  }}
                  title="Mute or unmute instant in-app order chime"
                  className="inline-flex min-h-[36px] items-center gap-1.5 border border-white/20 bg-black px-3 py-1.5 text-[10px] font-mono tracking-[0.12em] uppercase text-neutral-200 hover:border-[#B85C62] hover:text-[#D99A9D] transition-colors"
                >
                  {soundSettings.muted || soundSettings.preset === 'silent' ? (
                    <VolumeX className="h-3.5 w-3.5 text-neutral-400" />
                  ) : (
                    <Volume2 className="h-3.5 w-3.5 text-[#D99A9D]" />
                  )}
                  <span>
                    {soundSettings.muted || soundSettings.preset === 'silent'
                      ? 'Sound Muted'
                      : `Chime ${Math.round(soundSettings.volume * 100)}%`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('alerts')}
                  className="inline-flex min-h-[36px] items-center gap-1 border border-white/15 px-3 py-1.5 text-[10px] tracking-[0.14em] uppercase text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D] transition-colors"
                >
                  <span>Sound Settings</span>
                </button>
                {!isFirestoreAdminConnected && (
                  <button
                    type="button"
                    onClick={() => void handleConnectFirestore()}
                    className="min-h-[36px] border border-[#B85C62]/60 px-3 py-1.5 text-[10px] tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white transition-colors"
                  >
                    Connect Firestore Sync
                  </button>
                )}
              </div>
            </div>

            {/* Order Status Filters */}
            <div className="flex flex-nowrap overflow-x-auto sm:flex-wrap gap-2 pb-1">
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
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setOrderFilter(tab.id)}
                  className={`min-h-[36px] shrink-0 whitespace-nowrap px-3.5 py-1.5 text-[11px] tracking-[0.12em] uppercase transition-colors ${
                    orderFilter === tab.id
                      ? 'border border-[#CE777C]/60 bg-[#873D43] text-white font-semibold'
                      : 'border border-white/15 text-[#BDBDBD] hover:border-[#B85C62]/70 hover:text-[#D99A9D]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {filteredOrders.length === 0 ? (
              <div className="border border-white/10 bg-[#080808] p-10 text-center text-xs text-neutral-400">
                {orders.length === 0
                  ? 'No orders placed yet.'
                  : `No ${formatOrderStatusLabel(orderFilter).toLowerCase()} orders at the moment.`}
              </div>
            ) : (
              <div className="space-y-4">
                {filteredOrders.map((order) => {
                  const isWhatsApp =
                    order.payment_method === 'whatsapp' ||
                    order.payment_provider === 'whatsapp' ||
                    order.order_source === 'whatsapp';
                  const isPaid = order.payment_status === 'paid';
                  const isExpanded = expandedOrderId === order.id;
                  const isNewlyArrived = Boolean(newlyArrivedIds[order.id]);
                  const sourceLabel = formatOrderSourceLabel(order.order_source);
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
                  const sd = shippingDrafts[order.id] || {
                    internalCostInput: '',
                    carrier: '',
                    trackingNumber: '',
                  };

                  return (
                    <div
                      key={order.id}
                      ref={(el) => {
                        orderRowRefs.current[order.id] = el;
                      }}
                      className={`border bg-[#080808] p-4 sm:p-5 space-y-4 transition-colors ${
                        isNewlyArrived ? 'crescent-new-order-row border-[#B85C62]' : isExpanded ? 'border-[#B85C62]/70' : 'border-white/15'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm sm:text-base font-bold text-white">
                              {order.order_number}
                            </span>
                            {isNewlyArrived && (
                              <span className="bg-[#D99A9D] px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-[#0B0607]">
                                NEW
                              </span>
                            )}
                            <span className="border border-white/25 bg-black px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-200">
                              {sourceLabel}
                            </span>
                            <span
                              className={`border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] ${
                                isPaid
                                  ? 'border-[#B85C62] bg-[#D99A9D] text-[#0B0607] font-semibold'
                                  : 'border-[#B85C62]/50 bg-black text-[#D99A9D]'
                              }`}
                            >
                              {order.payment_status}
                            </span>
                            <span
                              className={`border px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] ${
                                order.order_status === 'awaiting_verification'
                                  ? 'border-[#B85C62]/70 bg-[#57282D]/60 text-[#D99A9D] font-semibold'
                                  : 'border-white/20 bg-black text-neutral-300'
                              }`}
                            >
                              {formatOrderStatusLabel(order.order_status)}
                            </span>
                          </div>
                          <p className="text-xs text-white font-medium">
                            {order.customer_name} · <span className="font-mono text-neutral-300">{order.customer_phone}</span>
                          </p>
                          <p className="text-[11px] text-[#BDBDBD]">
                            {new Date(order.created_at).toLocaleString()} ·{' '}
                            {order.shipping_city || order.shipping_country}
                          </p>
                        </div>

                        <div className="text-right shrink-0 space-y-2">
                          <p className="font-mono text-base font-bold text-[#D99A9D] tabular-nums">
                            {formatOrderTotalDH(order.total, order.currency)}
                          </p>
                          {isWhatsApp && (
                            <p className="font-mono text-[10px] uppercase tracking-[0.12em] text-[#BDBDBD]">
                              DB-Calculated Total
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedOrderId((prev) => (prev === order.id ? null : order.id))
                            }
                            className="inline-flex items-center gap-1 border border-white/20 px-2.5 py-1 text-[10px] tracking-[0.14em] uppercase text-neutral-200 hover:border-[#B85C62] hover:text-[#D99A9D]"
                          >
                            <span>{isExpanded ? 'Hide Details' : 'Details'}</span>
                            {isExpanded ? (
                              <ChevronUp className="h-3 w-3" />
                            ) : (
                              <ChevronDown className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isWhatsApp && (
                        <div className="border border-[#B85C62]/30 bg-black px-3.5 py-2.5 text-[11px] text-neutral-300 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-mono uppercase tracking-[0.12em] text-[#D99A9D]">
                              <ShieldCheck className="h-3.5 w-3.5" />
                              <span>Database-Verified Pricing (WhatsApp Text Ignored)</span>
                            </span>
                            <span className="font-mono text-[#D99A9D]">
                              Verified Total: {formatOrderTotalDH(order.total, order.currency)}
                            </span>
                          </div>
                          {catalogPriceDiffers && (
                            <p className="font-mono text-[10px] text-[#BDBDBD]">
                              Live store catalog currently totals {formatOrderTotalDH(liveCatalogTotal, order.currency)}. Use Recalculate &amp; Confirm if applying current store pricing.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Primary Action Strip */}
                      <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-3">
                        {isWhatsApp ? (
                          <>
                            {order.order_status !== 'confirmed' && (
                              <button
                                type="button"
                                disabled={verifyingOrderId === order.id}
                                onClick={() => void handleVerifyWhatsAppOrder(order, false)}
                                className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>
                                  {verifyingOrderId === order.id
                                    ? 'Verifying...'
                                    : 'Confirm Order & DB Price'}
                                </span>
                              </button>
                            )}
                            {catalogPriceDiffers && (
                              <button
                                type="button"
                                disabled={verifyingOrderId === order.id}
                                onClick={() => void handleVerifyWhatsAppOrder(order, true)}
                                className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/55 bg-black px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white transition-colors disabled:opacity-50"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                <span>Recalculate &amp; Confirm</span>
                              </button>
                            )}
                          </>
                        ) : (
                          order.order_status !== 'confirmed' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderStatusChange(order, 'confirmed')}
                              className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                            >
                              <Check className="h-3.5 w-3.5" />
                              <span>Accept</span>
                            </button>
                          )
                        )}
                        {order.order_status !== 'declined' && (
                          <button
                            type="button"
                            onClick={() => void handleOrderStatusChange(order, 'declined')}
                            className="inline-flex min-h-[38px] items-center gap-1.5 border border-white/25 bg-black px-3.5 py-1.5 text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD] transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                          >
                            <X className="h-3.5 w-3.5" />
                            <span>Decline</span>
                          </button>
                        )}
                        {isWhatsApp && !isPaid && (
                          <button
                            type="button"
                            onClick={() => void handleConfirmWhatsAppPayment(order)}
                            className="min-h-[38px] border border-[#B85C62]/60 bg-[#57282D]/60 px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white transition-colors"
                          >
                            Mark WhatsApp Paid
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setReceiptOrder(order)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/60 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                        >
                          <ReceiptIcon className="h-3.5 w-3.5" />
                          <Printer className="h-3.5 w-3.5" />
                          <span>Receipt</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void downloadOrderReceiptPdf(order)}
                          className="inline-flex min-h-[38px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                        >
                          <Download className="h-3.5 w-3.5" />
                          <span>PDF</span>
                        </button>
                        <select
                          value={order.order_status}
                          onChange={(e) =>
                            void handleOrderStatusChange(order, e.target.value as OrderStatus)
                          }
                          aria-label={`Change status for ${order.order_number}`}
                          className="ml-auto min-h-[38px] border border-white/20 bg-black px-3 py-1.5 font-mono text-xs uppercase text-white focus:border-white focus:outline-none"
                        >
                          <option value="awaiting_verification">Awaiting Owner Verification</option>
                          <option value="processing">Processing</option>
                          <option value="confirmed">Confirmed</option>
                          <option value="declined">Declined</option>
                          <option value="shipped" disabled={!isPaid}>
                            Shipped {!isPaid ? '(Paid Req.)' : ''}
                          </option>
                          <option value="delivered" disabled={!isPaid}>
                            Delivered {!isPaid ? '(Paid Req.)' : ''}
                          </option>
                          <option value="cancelled">Cancelled</option>
                        </select>
                      </div>

                      {isExpanded && (
                        <div className="space-y-4 border-t border-white/10 pt-4 text-xs">
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                            <div className="border border-white/10 bg-black p-3.5 space-y-1">
                              <p className="text-[10px] tracking-[0.16em] uppercase text-neutral-500">
                                Customer &amp; Delivery
                              </p>
                              <p className="font-medium text-white">{order.customer_name}</p>
                              {order.customer_email && (
                                <p className="font-mono text-neutral-300 break-all">
                                  {order.customer_email}
                                </p>
                              )}
                              <p className="font-mono text-neutral-300">{order.customer_phone}</p>
                              <p className="text-neutral-400">
                                {[order.shipping_address, order.shipping_city, order.shipping_country]
                                  .filter((v) => Boolean(v && v.trim()))
                                  .join(', ')}
                              </p>
                            </div>

                            <div className="border border-white/10 bg-black p-3.5 space-y-1.5">
                              <p className="text-[10px] tracking-[0.16em] uppercase text-neutral-500">
                                Database Line Items ({order.items.length})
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
                                  <div key={idx} className="flex justify-between gap-2 text-neutral-300">
                                    <span className="truncate">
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
                                    <span className="font-mono text-white tabular-nums shrink-0">
                                      {formatMoney(item.price * item.quantity, order.currency)}
                                    </span>
                                  </div>
                                );
                              })}
                              <div className="flex justify-between border-t border-white/10 pt-1.5 font-mono text-[11px] font-semibold text-white">
                                <span>Server-Calculated Total</span>
                                <span>{formatOrderTotalDH(order.total, order.currency)}</span>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              value={sd.internalCostInput}
                              onChange={(e) =>
                                setShippingDrafts((prev) => ({
                                  ...prev,
                                  [order.id]: { ...sd, internalCostInput: e.target.value },
                                }))
                              }
                              placeholder={`Ship cost (${order.currency})`}
                              className="h-10 border border-white/20 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-white focus:outline-none"
                            />
                            <input
                              type="text"
                              value={sd.carrier}
                              onChange={(e) =>
                                setShippingDrafts((prev) => ({
                                  ...prev,
                                  [order.id]: { ...sd, carrier: e.target.value },
                                }))
                              }
                              placeholder="Carrier (e.g. DHL)"
                              className="h-10 border border-white/20 bg-black px-3 text-xs text-white placeholder:text-neutral-600 focus:border-white focus:outline-none"
                            />
                            <input
                              type="text"
                              value={sd.trackingNumber}
                              onChange={(e) =>
                                setShippingDrafts((prev) => ({
                                  ...prev,
                                  [order.id]: { ...sd, trackingNumber: e.target.value },
                                }))
                              }
                              placeholder="Tracking #"
                              className="h-10 border border-white/20 bg-black px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-white focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingShippingId === order.id}
                              onClick={() => void handleSaveOrderShipping(order)}
                              className="h-10 border border-white/25 px-3 text-[11px] tracking-[0.14em] uppercase text-white hover:bg-white hover:text-black transition-colors disabled:opacity-50"
                            >
                              {savingShippingId === order.id ? 'Saving...' : 'Save Tracking'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* TAB 2: PRODUCTS & COMPARE-AT PRICING */}
        {activeTab === 'products' && (
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="font-display text-2xl sm:text-3xl text-[#D99A9D]">Products &amp; Pricing</h1>
                <p className="text-xs text-[#BDBDBD]">
                  Manage category visibility, previous prices, live selling prices, automatic discount %, and stock.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...EMPTY_DRAFT, sort_order: products.length });
                  setShowProductForm(true);
                }}
                className="inline-flex min-h-[42px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
              >
                <Plus className="h-4 w-4" />
                <span>Add Piece</span>
              </button>
            </div>

            {/* Category Visibility Control Strip */}
            <div className="border border-[#B85C62]/30 bg-[#080808] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-xs font-semibold tracking-[0.14em] uppercase text-[#D99A9D]">
                    Public Category Visibility
                  </h2>
                  <p className="text-[11px] text-[#BDBDBD]">
                    Toggle individual categories without deleting categories or saved garments.
                  </p>
                </div>
                <span className="font-mono text-[10px] uppercase text-[#BDBDBD]">
                  {categoriesList.filter((c) => c.visible).length}/{categoriesList.length} Visible
                </span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {categoriesList.map((cat) => {
                  const busyToggle = togglingCategorySlug === cat.slug;
                  return (
                    <div
                      key={cat.slug}
                      className={`flex items-center justify-between gap-3 border px-3 py-2.5 ${
                        cat.visible
                          ? 'border-[#B85C62]/40 bg-black/80'
                          : 'border-white/15 bg-[#050506]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-xs font-semibold uppercase tracking-[0.1em] text-white">
                            {cat.name}
                          </span>
                          <span
                            className={`border px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                              cat.visible
                                ? 'border-[#B85C62]/60 bg-[#57282D]/60 text-[#D99A9D]'
                                : 'border-white/20 bg-white/5 text-[#BDBDBD]'
                            }`}
                          >
                            {cat.visible ? 'Visible' : 'Hidden'}
                          </span>
                        </div>
                        <p className="font-mono text-[10px] text-[#BDBDBD]">
                          {cat.product_count} item{cat.product_count === 1 ? '' : 's'}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cat.visible}
                        aria-label={`${cat.visible ? 'Hide' : 'Show'} ${cat.name} category`}
                        disabled={busyToggle}
                        onClick={() => void handleToggleCategoryVisibility(cat)}
                        className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] transition-colors disabled:opacity-50 ${
                          cat.visible
                            ? 'border-[#B85C62]/75 bg-[#873D43] text-white hover:bg-[#B85C62]'
                            : 'border-white/25 bg-black text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]'
                        }`}
                      >
                        {cat.visible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                        <span>{busyToggle ? 'Saving...' : cat.visible ? 'Hide' : 'Show'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {showProductForm && (
              <form
                onSubmit={handleSaveProduct}
                className="border border-white/20 bg-[#080808] p-5 space-y-4"
              >
                <div className="flex items-center justify-between border-b border-white/10 pb-3">
                  <h2 className="font-display text-xl text-white">
                    {draft.id ? 'Edit Product' : 'New Product'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setShowProductForm(false);
                      setDraft(EMPTY_DRAFT);
                    }}
                    className="text-xs tracking-[0.14em] uppercase text-[#BDBDBD] hover:text-[#D99A9D]"
                  >
                    Cancel
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                      Product Name
                    </label>
                    <input
                      type="text"
                      required
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      className="h-11 w-full border border-white/20 bg-black px-3 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                        Category
                      </label>
                      <input
                        type="text"
                        value={draft.category}
                        onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                        className="h-11 w-full border border-white/20 bg-black px-3 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                        Currency
                      </label>
                      <select
                        value={draft.currency}
                        onChange={(e) => setDraft({ ...draft, currency: e.target.value })}
                        className="h-11 w-full border border-white/20 bg-black px-3 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      >
                        <option value="MAD">MAD</option>
                        <option value="USD">USD</option>
                        <option value="EUR">EUR</option>
                      </select>
                    </div>
                  </div>
                </div>

                {(() => {
                  const sellNum = Number(draft.price);
                  const origNum = Number(draft.compare_at_price);
                  const validDiscount =
                    Number.isFinite(sellNum) &&
                    Number.isFinite(origNum) &&
                    origNum > sellNum &&
                    origNum > 0;
                  const pct = validDiscount ? Math.round(((origNum - sellNum) / origNum) * 100) : 0;

                  return (
                    <div className="grid grid-cols-1 gap-3 border border-white/10 bg-black/60 p-3.5 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                          Selling Price
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={draft.price}
                          onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                          className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                          Previous Price (Optional)
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={draft.compare_at_price}
                          onChange={(e) => setDraft({ ...draft, compare_at_price: e.target.value })}
                          placeholder="Leave blank if none"
                          className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-sm text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                        />
                      </div>
                      <div className="flex flex-col justify-between gap-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#BDBDBD] uppercase tracking-[0.12em]">Discount</span>
                          <span className="font-mono font-bold text-[#D99A9D]">
                            {validDiscount && pct >= 1 ? `-${pct}%` : '—'}
                          </span>
                        </div>
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-neutral-200">
                          <input
                            type="checkbox"
                            checked={draft.show_compare_at_price}
                            onChange={(e) =>
                              setDraft({ ...draft, show_compare_at_price: e.target.checked })
                            }
                            className="h-4 w-4 accent-[#B85C62]"
                          />
                          <span>Show previous price</span>
                        </label>
                      </div>
                    </div>
                  );
                })()}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                      Sizes (comma separated)
                    </label>
                    <input
                      type="text"
                      required
                      value={draft.sizesInput}
                      onChange={(e) => setDraft({ ...draft, sizesInput: e.target.value })}
                      className="h-10 w-full border border-white/20 bg-black px-3 font-mono text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-5 pt-4 sm:pt-5">
                    <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.published}
                        onChange={(e) => setDraft({ ...draft, published: e.target.checked })}
                        className="h-4 w-4 accent-[#B85C62]"
                      />
                      <span>Published</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.sold_out}
                        onChange={(e) => setDraft({ ...draft, sold_out: e.target.checked })}
                        className="h-4 w-4 accent-[#B85C62]"
                      />
                      <span>Sold Out</span>
                    </label>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="border border-white/10 bg-black p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] uppercase tracking-[0.14em] text-neutral-300">
                        Front Photo
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 border border-[#B85C62]/50 px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[#D99A9D] hover:bg-[#873D43] hover:text-white">
                        <Upload className="h-3 w-3" />
                        <span>{uploadingField === 'front' ? 'Uploading...' : 'Upload'}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => void handleImageUpload('front', e.target.files?.[0])}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={draft.front_image_url}
                      onChange={(e) => setDraft({ ...draft, front_image_url: e.target.value })}
                      placeholder="Image URL"
                      className="h-9 w-full border border-white/15 bg-[#0A0A0A] px-2.5 text-xs text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div className="border border-white/10 bg-black p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] uppercase tracking-[0.14em] text-neutral-300">
                        Back Photo
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 border border-[#B85C62]/50 px-2.5 py-1 text-[10px] uppercase tracking-[0.12em] text-[#D99A9D] hover:bg-[#873D43] hover:text-white">
                        <Upload className="h-3 w-3" />
                        <span>{uploadingField === 'back' ? 'Uploading...' : 'Upload'}</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="hidden"
                          onChange={(e) => void handleImageUpload('back', e.target.files?.[0])}
                        />
                      </label>
                    </div>
                    <input
                      type="text"
                      value={draft.back_image_url}
                      onChange={(e) => setDraft({ ...draft, back_image_url: e.target.value })}
                      placeholder="Image URL"
                      className="h-9 w-full border border-white/15 bg-[#0A0A0A] px-2.5 text-xs text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                </div>

                <SizeGuideEditor
                  rows={draft.size_guide}
                  productSizesInput={draft.sizesInput}
                  published={draft.published}
                  onChange={(size_guide) => setDraft({ ...draft, size_guide })}
                />

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowProductForm(false);
                      setDraft(EMPTY_DRAFT);
                    }}
                    className="min-h-[42px] border border-white/20 px-4 text-xs uppercase tracking-[0.14em] text-[#BDBDBD] hover:border-[#B85C62] hover:text-[#D99A9D]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-[42px] border border-[#B85C62]/75 bg-[#873D43] px-5 text-xs font-semibold uppercase tracking-[0.14em] text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    {busy ? 'Saving...' : draft.id ? 'Update Price & Details' : 'Create Product'}
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-white/10 border border-white/15 bg-[#080808]">
              {products.map((product) => {
                const isCategoryHidden = hiddenCategorySlugs.has(
                  resolveCategorySlug(product.category)
                );
                const hasDiscount =
                  Boolean(product.show_compare_at_price) &&
                  typeof product.compare_at_price === 'number' &&
                  product.compare_at_price > product.price;
                const pct = hasDiscount
                  ? Math.round(
                      ((product.compare_at_price! - product.price) /
                        product.compare_at_price!) *
                        100
                    )
                  : 0;

                return (
                  <div
                    key={product.id}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="h-16 w-14 shrink-0 overflow-hidden border border-white/10 bg-black">
                        {product.front_image_url ? (
                          <img
                            src={product.front_image_url}
                            alt={product.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-[#BDBDBD]">
                          <span>
                            {product.category} · {product.published ? 'Published' : 'Draft'} ·{' '}
                            {product.sold_out ? 'Sold Out' : 'Available'}
                          </span>
                          {isCategoryHidden && (
                            <span className="border border-[#B85C62]/70 bg-[#57282D]/60 px-1.5 py-0.5 font-mono text-[9px] text-[#D99A9D]">
                              Category Hidden
                            </span>
                          )}
                        </div>
                        <h3 className="truncate text-sm font-medium text-white">{product.name}</h3>
                        <p className="font-mono text-xs text-[#D99A9D] tabular-nums">
                          {formatMoney(product.price, product.currency)}
                          {hasDiscount && pct >= 1 && (
                            <>
                              {' '}
                              <span className="text-[#BDBDBD] line-through">
                                {formatMoney(product.compare_at_price!, product.currency)}
                              </span>{' '}
                              <span className="border border-[#B85C62]/70 bg-[#57282D]/60 px-1.5 py-0.5 text-[10px] text-[#D99A9D]">
                                -{pct}%
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          void handleQuickProductPatch(product.id, {
                            published: !product.published,
                          })
                        }
                        className="inline-flex h-9 items-center gap-1 border border-white/15 px-2.5 text-[11px] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        {product.published ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                        <span>{product.published ? 'Hide' : 'Publish'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleQuickProductPatch(product.id, {
                            sold_out: !product.sold_out,
                          })
                        }
                        className="h-9 border border-white/15 px-2.5 text-[11px] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        {product.sold_out ? 'Restock' : 'Sold Out'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleEditProduct(product)}
                        className="h-9 border border-[#B85C62]/75 bg-[#873D43] px-3 text-[11px] font-semibold uppercase text-white transition-colors hover:bg-[#B85C62]"
                      >
                        Edit Price
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* TAB 2B: WAITLIST */}
        {activeTab === 'waitlist' && (
          <WaitlistManager
            isFirestoreAdminConnected={isFirestoreAdminConnected}
            onConnectFirestoreAdmin={handleConnectFirestore}
            onNotify={notify}
            onError={setErrorMsg}
          />
        )}

        {/* TAB 2C: SCHEDULED EARLY ACCESS PASSWORD DELIVERY */}
        {activeTab === 'early-access' && (
          <EarlyAccessDeliveryManager
            ownerToken={ownerToken}
            isFirestoreAdminConnected={isFirestoreAdminConnected}
            onConnectFirestoreAdmin={handleConnectFirestore}
            refreshSignal={earlyAccessRefreshSignal}
            onOpenSettings={() => navigate('/admin')}
            onNotify={notify}
            onError={setErrorMsg}
          />
        )}

        {/* TAB 3: PUSH ALERTS & CONNECTED OWNER DEVICES */}
        {activeTab === 'alerts' && (
          <section className="space-y-6">
            <div>
              <h1 className="font-display text-2xl sm:text-3xl text-[#D99A9D]">
                Notifications &amp; Sound
              </h1>
              <p className="text-xs text-[#BDBDBD]">
                Configure instant two-tone chimes while CRESCENT OWNER is open, plus OS push alerts when the app is closed.
              </p>
            </div>

            {/* In-App New Order Sound Card */}
            <div className="border border-[#B85C62]/30 bg-[#080808] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
                <div className="space-y-1">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-[#D99A9D]">
                    In-App New Order Chime
                  </h2>
                  <p className="text-xs text-[#BDBDBD]">
                    Plays once immediately when a brand-new order arrives while the dashboard is open.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => updateSoundSettings({ muted: !soundSettings.muted })}
                    className={`inline-flex min-h-[38px] items-center gap-1.5 border px-3.5 py-1.5 text-[11px] tracking-[0.12em] uppercase transition-colors ${
                      soundSettings.muted
                        ? 'border-[#B85C62] bg-[#57282D]/60 text-[#D99A9D] font-semibold'
                        : 'border-white/25 bg-black text-white hover:border-[#B85C62] hover:text-[#D99A9D]'
                    }`}
                  >
                    {soundSettings.muted ? (
                      <VolumeX className="h-3.5 w-3.5" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5" />
                    )}
                    <span>{soundSettings.muted ? 'Muted' : 'Active'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePreviewSound()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-4 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                  >
                    <Play className="h-3.5 w-3.5" />
                    <span>Preview</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label
                    htmlFor="owner-sound-preset"
                    className="block text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]"
                  >
                    Sound Tone
                  </label>
                  <select
                    id="owner-sound-preset"
                    value={soundSettings.preset}
                    onChange={(e) => {
                      const nextPreset = e.target.value as OrderSoundPresetId;
                      updateSoundSettings({ preset: nextPreset });
                      if (nextPreset !== 'silent') {
                        void unlockOrderAudio().then((ok) => {
                          if (ok) setAudioUnlocked(true);
                        });
                        void playOrderArrivalSound({
                          preset: nextPreset,
                          volume: soundSettings.volume <= 0.05 ? 0.85 : soundSettings.volume,
                          ignoreMute: true,
                        });
                      }
                    }}
                    className="h-11 w-full border border-white/20 bg-black px-3 text-xs text-white focus:border-[#B85C62] focus:outline-none"
                  >
                    {ORDER_SOUND_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-neutral-400">
                    {ORDER_SOUND_PRESETS.find((p) => p.id === soundSettings.preset)?.description}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="owner-sound-volume"
                      className="text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]"
                    >
                      Volume
                    </label>
                    <span className="font-mono text-xs text-[#D99A9D] tabular-nums">
                      {soundSettings.muted ? 'MUTED' : `${Math.round(soundSettings.volume * 100)}%`}
                    </span>
                  </div>
                  <div className="flex h-11 items-center gap-3 border border-white/15 bg-black px-3">
                    <VolumeX className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
                    <input
                      id="owner-sound-volume"
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={Math.round(soundSettings.volume * 100)}
                      onChange={(e) => {
                        const pct = Number(e.target.value);
                        updateSoundSettings({
                          volume: Math.min(1, Math.max(0, pct / 100)),
                          muted: pct === 0,
                        });
                      }}
                      className="w-full accent-[#B85C62] cursor-pointer"
                    />
                    <Volume2 className="h-3.5 w-3.5 text-[#D99A9D] shrink-0" />
                  </div>
                  <p className="font-mono text-[10px] text-neutral-400">
                    Audio Engine: {audioUnlocked ? 'Ready for instant chime' : 'Tap Preview or anywhere to arm browser audio'}
                  </p>
                </div>
              </div>
            </div>

            {isIOS && !isInstalled && (
              <div className="border border-[#B85C62]/40 bg-[#080808] p-4 space-y-2 text-xs text-neutral-200">
                <div className="flex items-center gap-2 font-semibold uppercase tracking-[0.14em] text-[#D99A9D]">
                  <Smartphone className="h-4 w-4" />
                  <span>iPhone Installation Required for Push</span>
                </div>
                <p className="leading-relaxed text-[#BDBDBD]">
                  On iOS 16.4+, Apple delivers Web Push notifications only after adding the app to your Home Screen:
                  tap <strong>Share</strong> in Safari → <strong>Add to Home Screen</strong>, open <strong>CRESCENT OWNER</strong> from your Home Screen, and tap <strong>Enable Push Notifications</strong>.
                </p>
              </div>
            )}

            <div className="border border-white/15 bg-[#080808] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold uppercase tracking-[0.16em] text-white">
                    This Device Status
                  </p>
                  <p className="font-mono text-xs text-[#BDBDBD]">
                    Permission: {pushPermission} · Subscribed Here:{' '}
                    {pushSubscribedHere ? 'Yes' : 'No'} · SW:{' '}
                    {swStatus.active ? 'Active' : swStatus.state} · Live Sync: {wsStatus}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!pushSubscribedHere ? (
                    <button
                      type="button"
                      disabled={pushBusy}
                      onClick={() => void handleEnablePush()}
                      className="inline-flex min-h-[42px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                    >
                      <Bell className="h-4 w-4" />
                      <span>{pushBusy ? 'Enabling...' : 'Enable Push Notifications'}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={pushBusy}
                        onClick={() => void handleEnablePush()}
                        className="inline-flex min-h-[42px] items-center gap-2 border border-white/25 px-4 py-2 text-xs tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Re-Sync Device</span>
                      </button>
                      <button
                        type="button"
                        disabled={pushBusy}
                        onClick={() => void handleDisablePush()}
                        className="inline-flex min-h-[42px] items-center gap-2 border border-white/25 px-4 py-2 text-xs tracking-[0.14em] uppercase text-neutral-300 hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                      >
                        <BellOff className="h-3.5 w-3.5" />
                        <span>Disable</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={() => void handleSendTestPush()}
                    className="inline-flex min-h-[42px] items-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-4 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    <span>{pushBusy ? 'Sending...' : 'Send Test Notification'}</span>
                  </button>
                </div>
              </div>
            </div>

            {pushDiag && (
              <div className="border border-white/15 bg-[#080808] p-5 space-y-3">
                <p className="text-xs font-semibold tracking-[0.16em] uppercase text-[#D99A9D]">
                  Backend Push &amp; Service Worker Diagnostics
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 font-mono text-[11px] text-neutral-300">
                  <div className="border border-white/10 px-3 py-2">
                    <span className="text-neutral-500">VAPID Source: </span>
                    <span className="text-white uppercase">
                      {pushDiag.keySource === 'database-fallback'
                        ? 'DATABASE FALLBACK (ENV INVALID)'
                        : pushDiag.keySource}
                    </span>
                    {pushDiag.publicKeyPrefix && (
                      <span className="text-neutral-500"> ({pushDiag.publicKeyPrefix}…)</span>
                    )}
                  </div>
                  <div className="border border-white/10 px-3 py-2">
                    <span className="text-neutral-500">Keypair Match: </span>
                    <span className={pushDiag.vapidKeysMatch ? 'text-[#D99A9D]' : 'text-[#CE777C]'}>
                      {pushDiag.vapidKeysMatch ? 'VALID (P-256 Match)' : 'INVALID / MISMATCH'}
                    </span>
                  </div>
                  <div className="border border-white/10 px-3 py-2">
                    <span className="text-neutral-500">VAPID Subject: </span>
                    <span className="text-white">{pushDiag.vapidSubject}</span>
                  </div>
                  <div className="border border-white/10 px-3 py-2">
                    <span className="text-neutral-500">Service Worker: </span>
                    <span className="text-[#D99A9D]">
                      {swStatus.active ? `Active (${swStatus.scope || '/owner'})` : swStatus.state}
                    </span>
                  </div>
                </div>
                {pushDiag.envError && (
                  <p className="border border-[#B85C62]/40 bg-black px-3 py-2 font-mono text-xs text-[#D99A9D]">
                    Env Secret Warning: {pushDiag.envError} Using the verified database VAPID keypair so notifications continue working.
                  </p>
                )}
                {pushDiag.error && (
                  <p className="border border-[#B85C62] bg-black px-3 py-2 font-mono text-xs text-white">
                    Config Error: {pushDiag.error}
                  </p>
                )}
              </div>
            )}

            <div className="border border-white/15 bg-[#080808] p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                  Registered Owner Devices ({subscriptions.length})
                </h2>
                {subscriptions.length > 0 && (
                  <button
                    type="button"
                    disabled={pushBusy}
                    onClick={() => void handleSendTestPush()}
                    className="border border-[#B85C62]/60 px-3 py-1 text-[10px] tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white"
                  >
                    Ping All Devices
                  </button>
                )}
              </div>

              {subscriptions.length === 0 ? (
                <p className="text-xs text-[#BDBDBD]">
                  No devices registered in the database yet. Tap &ldquo;Enable Push Notifications&rdquo; on your iPhone (opened from your Home Screen) and laptop to save your device subscription.
                </p>
              ) : (
                <div className="divide-y divide-white/10">
                  {subscriptions.map((sub) => (
                    <div
                      key={sub.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-white">
                          {sub.deviceLabel || 'Owner Device'}
                          {sub.endpointHost ? (
                            <span className="ml-2 font-mono text-[10px] text-neutral-400">
                              ({sub.endpointHost})
                            </span>
                          ) : null}
                        </p>
                        <p className="truncate font-mono text-[10px] text-neutral-500">
                          Registered {new Date(sub.createdAt).toLocaleString()}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemoveSubscription(sub.id)}
                        aria-label={`Remove ${sub.deviceLabel || 'Owner Device'}`}
                        className="inline-flex h-8 w-8 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-white/15 bg-black/95 sm:hidden backdrop-blur-md"
      >
        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] tracking-[0.1em] uppercase ${
            activeTab === 'orders' ? 'text-[#D99A9D] font-semibold' : 'text-neutral-500'
          }`}
        >
          <ShoppingBag className="h-4 w-4" />
          <span>Orders ({orderCounts.pending})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('products')}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] tracking-[0.1em] uppercase ${
            activeTab === 'products' ? 'text-[#D99A9D] font-semibold' : 'text-neutral-500'
          }`}
        >
          <Package className="h-4 w-4" />
          <span>Products</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('waitlist')}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] tracking-[0.1em] uppercase ${
            activeTab === 'waitlist' ? 'text-[#D99A9D] font-semibold' : 'text-neutral-500'
          }`}
        >
          <Mail className="h-4 w-4" />
          <span>Waitlist</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('early-access')}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] tracking-[0.1em] uppercase ${
            activeTab === 'early-access' ? 'text-[#D99A9D] font-semibold' : 'text-neutral-500'
          }`}
        >
          <KeyRound className="h-4 w-4" />
          <span>Access</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('alerts')}
          className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[9px] tracking-[0.1em] uppercase ${
            activeTab === 'alerts' ? 'text-[#D99A9D] font-semibold' : 'text-neutral-500'
          }`}
        >
          <Wifi className="h-4 w-4" />
          <span>Alerts ({subscriptions.length})</span>
        </button>
      </nav>

      {/* In-App Shopify-Inspired NEW ORDER Notification Stack */}
      {newOrderAlerts.length > 0 && (
        <aside
          aria-live="assertive"
          aria-label="New order alerts"
          className="fixed top-16 inset-x-3 sm:inset-x-auto sm:right-5 sm:w-[390px] z-40 space-y-2.5 pointer-events-none"
        >
          {newOrderAlerts.map((alertOrder) => (
            <div
              key={alertOrder.id}
              className="crescent-order-toast-enter pointer-events-auto border border-[#B85C62] bg-[#050505]/95 p-4 shadow-[0_20px_50px_rgba(87,40,45,0.45)] backdrop-blur-md space-y-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="bg-[#D99A9D] px-2 py-0.5 font-mono text-[10px] font-bold tracking-[0.18em] uppercase text-[#0B0607]">
                      NEW ORDER
                    </span>
                    <span className="border border-white/25 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-neutral-200">
                      {formatOrderSourceLabel(alertOrder.order_source)}
                    </span>
                    {alertOrder.order_status === 'awaiting_verification' && (
                      <span className="border border-[#B85C62]/60 bg-[#57282D]/60 px-2 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-[#D99A9D]">
                        Awaiting Owner Verification
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-[#BDBDBD]">
                      {formatOrderReceivedTime(alertOrder.created_at)}
                    </span>
                  </div>
                  <p className="font-mono text-sm font-bold text-white tracking-tight">
                    {alertOrder.order_number}
                  </p>
                  <p className="truncate text-xs text-neutral-200">
                    {alertOrder.customer_name}
                  </p>
                </div>

                <div className="flex flex-col items-end gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => dismissOrderAlert(alertOrder.id)}
                    aria-label={`Dismiss alert for ${alertOrder.order_number}`}
                    className="flex h-6 w-6 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <p className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                    {formatOrderTotalDH(alertOrder.total, alertOrder.currency)}
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-white/10 pt-2.5">
                <span className="truncate font-mono text-[10px] uppercase tracking-[0.12em] text-[#BDBDBD]">
                  {alertOrder.items.length} item{alertOrder.items.length === 1 ? '' : 's'} ·{' '}
                  {alertOrder.shipping_city || alertOrder.shipping_country}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    focusOrderById(alertOrder.id);
                    dismissOrderAlert(alertOrder.id);
                  }}
                  className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3.5 py-1 text-[10px] font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                >
                  <span>VIEW ORDER</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </aside>
      )}

      {/* iOS / Desktop Install Guide Sheet */}
      {showIOSInstallGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Install CRESCENT OWNER"
        >
          <div className="w-full max-w-md border border-white/25 bg-[#0A0A0A] p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h2 className="font-display text-xl text-white">Install CRESCENT OWNER</h2>
              <button
                type="button"
                onClick={() => setShowIOSInstallGuide(false)}
                aria-label="Close install guide"
                className="flex h-8 w-8 items-center justify-center text-neutral-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-3 text-xs leading-relaxed text-neutral-300">
                <li className="flex items-start gap-2.5">
                  <Share className="mt-0.5 h-4 w-4 shrink-0 text-white" />
                  <span>
                    1. Open <strong>/owner</strong> in iPhone <strong>Safari</strong> and tap the{' '}
                    <strong>Share</strong> button in the bottom/top toolbar.
                  </span>
                </li>
                <li>
                  2. Scroll down and tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  3. Open <strong>CRESCENT OWNER</strong> from your Home Screen icon, sign in, and tap{' '}
                  <strong>Enable Push Notifications</strong> under Alerts.
                </li>
              </ol>
            ) : (
              <p className="text-xs leading-relaxed text-neutral-300">
                In Chrome or Edge on Windows/Mac, open the browser menu (or click the{' '}
                <strong>Install</strong> icon in the address bar) and choose{' '}
                <strong>Install CRESCENT OWNER</strong>.
              </p>
            )}

            <button
              type="button"
              onClick={() => setShowIOSInstallGuide(false)}
              className="min-h-[42px] w-full bg-white text-xs font-semibold uppercase tracking-[0.16em] text-black"
            >
              Got It
            </button>
          </div>
        </div>
      )}
      <ReceiptModal order={receiptOrder} onClose={() => setReceiptOrder(null)} />
    </div>
  );
};
