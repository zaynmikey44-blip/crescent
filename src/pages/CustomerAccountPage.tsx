import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Heart,
  LogOut,
  MapPin,
  Package,
  Receipt,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  XCircle,
} from 'lucide-react';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { ReceiptModal } from '../components/ReceiptModal';
import { StoreFooter } from '../components/StoreFooter';
import { StoreHeader } from '../components/StoreHeader';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest, formatMoney, formatOrderStatusLabel } from '../lib/api';
import { auth } from '../lib/firebase';
import { getResponsiveImageProps } from '../lib/media';
import {
  fetchFirestoreOrderDetail,
  initializeCustomerOrderTracking,
  subscribeCustomerOrderTracking,
  type OrderTrackingDetail,
  type OrderTrackingRecord,
} from '../lib/orderTracking';
import { downloadOrderReceiptPdf } from '../lib/receiptPdf';
import type { Order, OrderStatus } from '../types/crescent';

export const CustomerAccountPage: React.FC = () => {
  const {
    customerToken,
    customerProfile,
    customerOrders,
    wishlistProducts,
    wishlistBusyId,
    pendingWishlistProductId,
    toggleWishlist,
    setSelectedProduct,
    signInCustomerWithGoogle,
    refreshCustomerData,
    logoutCustomer,
    authLoading,
    authError,
    clearAuthError,
    navigate,
  } = useCrescent();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('Morocco');

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const [trackingRecords, setTrackingRecords] = useState<OrderTrackingRecord[]>([]);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingLoaded, setTrackingLoaded] = useState(false);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [trackingQuery, setTrackingQuery] = useState('');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [detailByOrderId, setDetailByOrderId] = useState<Record<string, OrderTrackingDetail>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailErrorByOrderId, setDetailErrorByOrderId] = useState<Record<string, string>>({});
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [loadingReceiptId, setLoadingReceiptId] = useState<string | null>(null);
  const seededTrackingIdsRef = useRef<Set<string>>(new Set());

  const handleOpenCustomerReceipt = async (
    orderId: string,
    inlineOrder?: Order,
    downloadImmediately = false
  ) => {
    setErrorMsg(null);
    if (inlineOrder) {
      if (downloadImmediately) {
        await downloadOrderReceiptPdf(inlineOrder);
      } else {
        setReceiptOrder(inlineOrder);
      }
      return;
    }

    const matchedOrder = customerOrders.find((o) => o.id === orderId);
    if (matchedOrder) {
      if (downloadImmediately) {
        await downloadOrderReceiptPdf(matchedOrder);
      } else {
        setReceiptOrder(matchedOrder);
      }
      return;
    }

    if (!customerToken) return;
    setLoadingReceiptId(orderId);
    try {
      const res = await apiRequest<{ order: Order }>(
        `/api/orders/${encodeURIComponent(orderId)}/receipt`,
        { token: customerToken }
      );
      if (downloadImmediately) {
        await downloadOrderReceiptPdf(res.order);
      } else {
        setReceiptOrder(res.order);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load order receipt.');
    } finally {
      setLoadingReceiptId(null);
    }
  };

  useEffect(() => {
    if (customerProfile) {
      setFullName(customerProfile.full_name || '');
      setPhone(customerProfile.phone || '');
      setAddressLine(customerProfile.address_line || '');
      setCity(customerProfile.city || '');
      setCountry(customerProfile.country || 'Morocco');
    }
  }, [customerProfile]);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!customerToken || !uid) {
      setTrackingRecords([]);
      setTrackingLoaded(false);
      setTrackingLoading(false);
      setTrackingError(null);
      return;
    }

    setTrackingLoading(true);
    setTrackingError(null);
    const unsubscribe = subscribeCustomerOrderTracking(
      uid,
      (records) => {
        setTrackingRecords(records);
        setTrackingLoading(false);
        setTrackingLoaded(true);
      },
      (err) => {
        setTrackingLoading(false);
        setTrackingLoaded(true);
        let msg = 'Unable to load live Firestore order tracking.';
        try {
          const parsed = JSON.parse(err.message) as { error?: string };
          if (parsed?.error) msg = parsed.error;
        } catch {
          if (err.message) msg = err.message;
        }
        setTrackingError(msg);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [customerToken]);

  useEffect(() => {
    const user = auth.currentUser;
    if (!customerToken || !user?.uid || !user.emailVerified || !trackingLoaded) return;

    const existingIds = new Set(trackingRecords.map((r) => r.orderId));
    for (const order of customerOrders) {
      if (
        !existingIds.has(order.id) &&
        !seededTrackingIdsRef.current.has(order.id) &&
        (order.order_status === 'processing' || order.order_status === 'awaiting_verification') &&
        order.payment_status === 'pending'
      ) {
        seededTrackingIdsRef.current.add(order.id);
        void initializeCustomerOrderTracking({
          orderId: order.id,
          orderNumber: order.order_number,
          customerId: user.uid,
          customerName: order.customer_name,
          customerEmail: order.customer_email,
          customerPhone: order.customer_phone,
          shippingAddress: order.shipping_address,
          shippingCity: order.shipping_city,
          shippingCountry: order.shipping_country,
          subtotal: order.subtotal,
          total: order.total,
          currency: order.currency,
          orderStatus:
            order.order_status === 'awaiting_verification'
              ? 'awaiting_verification'
              : 'processing',
          items: order.items,
        }).catch((err) => {
          console.error('Auto-seed Firestore tracking error:', err);
        });
      }
    }
  }, [customerToken, trackingLoaded, trackingRecords, customerOrders]);

  const handleToggleOrderDetails = async (orderId: string) => {
    if (expandedOrderId === orderId) {
      setExpandedOrderId(null);
      return;
    }
    setExpandedOrderId(orderId);
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    setDetailLoadingId(orderId);
    setDetailErrorByOrderId((prev) => {
      const next = { ...prev };
      delete next[orderId];
      return next;
    });
    try {
      const detail = await fetchFirestoreOrderDetail(orderId, uid);
      if (detail) {
        setDetailByOrderId((prev) => ({ ...prev, [orderId]: detail }));
      } else {
        setDetailErrorByOrderId((prev) => ({
          ...prev,
          [orderId]: 'Order details are not yet synced to Firestore.',
        }));
      }
    } catch (err) {
      let msg = 'Unable to fetch order details from Firestore.';
      if (err instanceof Error) {
        try {
          const parsed = JSON.parse(err.message) as { error?: string };
          if (parsed?.error) msg = parsed.error;
        } catch {
          if (err.message) msg = err.message;
        }
      }
      setDetailErrorByOrderId((prev) => ({ ...prev, [orderId]: msg }));
    } finally {
      setDetailLoadingId((prev) => (prev === orderId ? null : prev));
    }
  };

  const trackingByOrderId = useMemo(() => {
    const map = new Map<string, OrderTrackingRecord>();
    for (const rec of trackingRecords) {
      map.set(rec.orderId, rec);
    }
    return map;
  }, [trackingRecords]);

  const trackedOrders = useMemo(() => {
    const sqlById = new Map(customerOrders.map((o) => [o.id, o]));
    const combined: Array<{
      orderId: string;
      orderNumber: string;
      orderStatus: OrderStatus;
      paymentStatus: string;
      trackingNote: string;
      shippingCarrier: string;
      trackingNumber: string;
      updatedAt: string | null;
      fromFirestore: boolean;
      total: number | null;
      currency: string;
      itemsSummary: string;
    }> = [];
    const seen = new Set<string>();

    for (const rec of trackingRecords) {
      seen.add(rec.orderId);
      const sqlOrder = sqlById.get(rec.orderId);
      combined.push({
        orderId: rec.orderId,
        orderNumber: rec.orderNumber || sqlOrder?.order_number || rec.orderId,
        orderStatus: rec.orderStatus,
        paymentStatus: rec.paymentStatus,
        trackingNote: rec.trackingNote,
        shippingCarrier: sqlOrder?.shipping_carrier || '',
        trackingNumber: sqlOrder?.tracking_number || '',
        updatedAt: rec.updatedAt || rec.createdAt || sqlOrder?.updated_at || null,
        fromFirestore: true,
        total: rec.total > 0 ? rec.total : sqlOrder ? sqlOrder.total : null,
        currency: rec.currency || sqlOrder?.currency || 'MAD',
        itemsSummary: sqlOrder
          ? sqlOrder.items.map((item) => `${item.name} (${item.size}) × ${item.quantity}`).join(', ')
          : '',
      });
    }

    for (const order of customerOrders) {
      if (seen.has(order.id)) continue;
      combined.push({
        orderId: order.id,
        orderNumber: order.order_number,
        orderStatus: order.order_status,
        paymentStatus: order.payment_status,
        trackingNote: '',
        shippingCarrier: order.shipping_carrier || '',
        trackingNumber: order.tracking_number || '',
        updatedAt: order.updated_at || order.created_at,
        fromFirestore: false,
        total: order.total,
        currency: order.currency,
        itemsSummary: order.items.map((item) => `${item.name} (${item.size}) × ${item.quantity}`).join(', '),
      });
    }

    const q = trackingQuery.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter((entry) => entry.orderNumber.toLowerCase().includes(q));
  }, [trackingRecords, customerOrders, trackingQuery]);

  const handleGoogleSignIn = () => {
    setErrorMsg(null);
    clearAuthError();
    setLoading(true);
    signInCustomerWithGoogle()
      .catch((err) => {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      })
      .finally(() => {
        setLoading(false);
      });
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerToken) return;
    setErrorMsg(null);
    setSaveMsg(null);

    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      setErrorMsg('Enter a valid phone number (7 to 15 digits).');
      return;
    }

    setLoading(true);
    try {
      await apiRequest('/api/customer/me', {
        method: 'PUT',
        token: customerToken,
        body: {
          full_name: fullName,
          phone,
          address_line: addressLine,
          city,
          country,
        },
      });
      await refreshCustomerData();
      setSaveMsg('Customer information updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save changes.');
    } finally {
      setLoading(false);
    }
  };

  const displayAuthError = errorMsg || authError;

  return (
    <div className="relative flex min-h-screen flex-col bg-transparent text-white">
      <AtmosphericCanvas intensity="subtle" />
      <StoreHeader />

      <main className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-12 sm:px-8">
        {!customerToken ? (
          <div className="mx-auto max-w-md border border-[#B85C62]/30 bg-[#070709]/90 p-6 backdrop-blur-md sm:p-8 space-y-6">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#BDBDBD]">Customer Access</p>
              <h1 className="mt-2 font-display text-3xl text-[#D99A9D]">Sign In</h1>
              <p className="mt-1 text-xs leading-relaxed text-[#BDBDBD]">
                Sign in with Google to synchronize your Favorites, shipping address, and CRESCENT order history
                across your phone and desktop.
              </p>
            </div>

            {pendingWishlistProductId && (
              <div className="flex items-center gap-2 border border-[#B85C62]/40 bg-black p-3 text-xs text-[#BDBDBD]">
                <Heart className="h-3.5 w-3.5 shrink-0 text-[#D99A9D]" />
                <span>Sign in below to save your selected piece to your Favorites.</span>
              </div>
            )}

            {displayAuthError && (
              <div className="space-y-3 border border-[#B85C62]/50 bg-[#57282D]/45 p-3.5 text-xs leading-relaxed text-[#D99A9D]">
                <p>{displayAuthError}</p>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  className="inline-flex min-h-[36px] items-center gap-1.5 border border-white/30 bg-black px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D] transition-colors"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{copiedLink ? 'Link Copied' : 'Copy Link for Safari / Chrome'}</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={loading || authLoading}
              className="inline-flex w-full min-h-[48px] items-center justify-center gap-2.5 border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
            >
              {loading || authLoading ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>Connecting...</span>
                </>
              ) : (
                <span>Continue with Google</span>
              )}
            </button>
          </div>
        ) : (
          <div className="space-y-10">
            <div className="flex flex-col gap-4 border border-white/15 bg-[#070709]/88 p-6 backdrop-blur-md sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs font-semibold tracking-[0.18em] uppercase text-[#BDBDBD]">Customer Account</p>
                <h1 className="mt-1 font-display text-4xl text-[#D99A9D]">
                  {customerProfile?.full_name || customerProfile?.email}
                </h1>
                <p className="mt-1 font-mono text-xs text-[#BDBDBD]">{customerProfile?.email}</p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => navigate('/store')}
                  className="min-h-[42px] border border-[#B85C62]/70 bg-black px-4 py-2 text-xs font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                >
                  Storefront
                </button>
                <button
                  type="button"
                  onClick={logoutCustomer}
                  className="inline-flex min-h-[42px] items-center gap-2 border border-white/25 bg-black px-4 py-2 text-xs tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>

            {/* Order Tracking (Live Firestore Sync) */}
            <section className="border border-white/15 bg-[#070709]/90 p-6 backdrop-blur-md space-y-6">
              <div className="flex flex-col gap-4 border-b border-white/15 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex items-center gap-2.5">
                    <Truck className="h-4 w-4 text-[#CE777C]" />
                    <h2 className="font-display text-2xl text-[#D99A9D]">Order Tracking</h2>
                  </div>
                  <p className="mt-1 text-xs text-[#BDBDBD]">
                    Real-time fulfillment status pulled directly from Firestore (Processing, Shipped, Delivered).
                  </p>
                </div>

                {(trackingRecords.length > 0 || customerOrders.length > 0) && (
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
                    <input
                      type="search"
                      value={trackingQuery}
                      onChange={(e) => setTrackingQuery(e.target.value)}
                      placeholder="Filter by order #..."
                      className="h-9 w-full border border-white/25 bg-black pl-8 pr-3 font-mono text-xs text-white placeholder:text-neutral-500 focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {trackingError && (
                <div className="border border-white/30 bg-white/10 p-3 text-xs text-white">
                  {trackingError}
                </div>
              )}

              {trackingLoading && trackedOrders.length === 0 ? (
                <div className="flex items-center justify-center gap-2 py-10 text-xs tracking-[0.16em] uppercase text-neutral-400">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>Loading Live Tracking...</span>
                </div>
              ) : trackedOrders.length === 0 ? (
                <div className="py-10 text-center space-y-3">
                  <p className="text-sm text-neutral-400">No tracked orders found for this account yet.</p>
                  <button
                    type="button"
                    onClick={() => navigate('/store')}
                    className="border border-white/25 px-5 py-2 text-xs tracking-[0.16em] uppercase text-white hover:border-white"
                  >
                    Browse Storefront
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {trackedOrders.map((entry) => {
                    const isCancelled = entry.orderStatus === 'cancelled';
                    const isDeclined = entry.orderStatus === 'declined';
                    const isTerminated = isCancelled || isDeclined;
                    const stepIndex =
                      entry.orderStatus === 'delivered'
                        ? 2
                        : entry.orderStatus === 'shipped'
                          ? 1
                          : 0;

                    const steps: Array<{
                      key: string;
                      label: string;
                      sublabel: string;
                      icon: React.ReactNode;
                    }> = [
                      {
                        key: 'processing',
                        label:
                          entry.orderStatus === 'confirmed'
                            ? 'Confirmed'
                            : entry.orderStatus === 'awaiting_verification'
                              ? 'Awaiting Owner Verification'
                              : 'Processing',
                        sublabel:
                          entry.orderStatus === 'confirmed'
                            ? 'Order confirmed · Preparing parcel'
                            : entry.orderStatus === 'awaiting_verification'
                              ? 'Owner verifying items & store pricing'
                              : 'Studio verification & packing',
                        icon: <Package className="h-3.5 w-3.5" />,
                      },
                      {
                        key: 'shipped',
                        label: 'Shipped',
                        sublabel: 'Handed to courier / in transit',
                        icon: <Truck className="h-3.5 w-3.5" />,
                      },
                      {
                        key: 'delivered',
                        label: 'Delivered',
                        sublabel: 'Arrived at destination',
                        icon: <Check className="h-3.5 w-3.5" />,
                      },
                    ];

                    return (
                      <div key={entry.orderId} className="border border-white/15 bg-black p-5 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="font-mono text-sm font-bold text-white">{entry.orderNumber}</span>
                              <span
                                className={`border px-2 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase ${
                                  entry.orderStatus === 'delivered'
                                    ? 'border-white bg-white text-black font-semibold'
                                    : isTerminated
                                      ? 'border-white/20 bg-neutral-900 text-neutral-400'
                                      : 'border-white/30 bg-[#080808] text-white'
                                }`}
                              >
                                {formatOrderStatusLabel(entry.orderStatus)}
                              </span>
                              <span className="border border-white/15 px-2 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase text-neutral-400">
                                Payment: {entry.paymentStatus}
                              </span>
                            </div>
                            {entry.itemsSummary && (
                              <p className="mt-1.5 text-xs text-neutral-400">{entry.itemsSummary}</p>
                            )}
                          </div>

                          <div className="text-right">
                            {entry.total !== null && (
                              <p className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                                {formatMoney(entry.total, entry.currency)}
                              </p>
                            )}
                            <p className="mt-0.5 font-mono text-[11px] text-[#BDBDBD]">
                              {entry.updatedAt
                                ? `Updated ${new Date(entry.updatedAt).toLocaleString()}`
                                : 'Pending update'}
                            </p>
                          </div>
                        </div>

                        {isTerminated ? (
                          <div className="flex items-center gap-2.5 border border-[#B85C62]/40 bg-[#57282D]/35 p-3 text-xs text-[#BDBDBD]">
                            <XCircle className="h-4 w-4 shrink-0 text-[#CE777C]" />
                            <span>
                              {isDeclined
                                ? 'This order was declined by CRESCENT and will not be dispatched.'
                                : 'This order was cancelled and will not be dispatched.'}
                            </span>
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 pt-1">
                            {steps.map((step, idx) => {
                              const reached = idx <= stepIndex;
                              const isCurrent = idx === stepIndex;
                              return (
                                <div
                                  key={step.key}
                                  className={`border p-3 transition-colors ${
                                    isCurrent
                                      ? 'border-[#B85C62] bg-[#57282D]/40'
                                      : reached
                                        ? 'border-[#B85C62]/45 bg-[#0A0A0A]'
                                        : 'border-white/10 bg-[#050505] opacity-60'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                      <span
                                        className={`flex h-6 w-6 items-center justify-center border ${
                                          reached
                                            ? 'border-[#CE777C] bg-[#873D43] text-white'
                                            : 'border-white/25 bg-black text-neutral-500'
                                        }`}
                                      >
                                        {step.icon}
                                      </span>
                                      <span className="text-xs font-semibold tracking-[0.12em] uppercase text-white">
                                        {step.label}
                                      </span>
                                    </div>
                                    {isCurrent && (
                                      <span className="font-mono text-[10px] font-bold tracking-[0.14em] uppercase text-[#D99A9D]">
                                        Current
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-2 text-[11px] text-[#BDBDBD]">{step.sublabel}</p>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {(entry.shippingCarrier || entry.trackingNumber) && (
                          <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-3 text-xs text-[#BDBDBD]">
                            {entry.shippingCarrier && (
                              <span>
                                <span className="uppercase tracking-[0.12em] text-neutral-400">Carrier: </span>
                                {entry.shippingCarrier}
                              </span>
                            )}
                            {entry.trackingNumber && (
                              <span className="font-mono text-[#D99A9D]">
                                <span className="font-sans uppercase tracking-[0.12em] text-neutral-400">
                                  Tracking #:{' '}
                                </span>
                                {entry.trackingNumber}
                              </span>
                            )}
                          </div>
                        )}

                        {entry.trackingNote && (
                          <p className="border-t border-white/10 pt-3 text-xs text-[#BDBDBD]">
                            <span className="uppercase tracking-[0.12em] text-neutral-400">Dispatch Note: </span>
                            {entry.trackingNote}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-3">
                          <span className="font-mono text-[11px] text-neutral-400">
                            {entry.fromFirestore ? 'Firestore Order Record' : 'Awaiting Firestore Sync'}
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={loadingReceiptId === entry.orderId}
                              onClick={() => void handleOpenCustomerReceipt(entry.orderId, undefined, false)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                            >
                              <Receipt className="h-3.5 w-3.5" />
                              <span>{loadingReceiptId === entry.orderId ? 'Loading...' : 'Receipt'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={loadingReceiptId === entry.orderId}
                              onClick={() => void handleOpenCustomerReceipt(entry.orderId, undefined, true)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-neutral-200 transition-colors hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleOrderDetails(entry.orderId)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 border border-[#B85C62]/70 bg-black px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                            >
                              <span>{expandedOrderId === entry.orderId ? 'Hide Details' : 'View Details'}</span>
                              {expandedOrderId === entry.orderId ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {expandedOrderId === entry.orderId && (
                          <div className="border-t border-white/15 bg-[#060606] p-4 space-y-5">
                            {detailLoadingId === entry.orderId ? (
                              <div className="flex items-center gap-2 py-4 text-xs tracking-[0.14em] uppercase text-neutral-400">
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                <span>Fetching order details from Firestore...</span>
                              </div>
                            ) : detailErrorByOrderId[entry.orderId] ? (
                              <p className="text-xs text-neutral-400">{detailErrorByOrderId[entry.orderId]}</p>
                            ) : detailByOrderId[entry.orderId] ? (
                              (() => {
                                const detail = detailByOrderId[entry.orderId];
                                const fsOrder = detail.order;
                                const fsItems = detail.items;
                                const shippingLine = [
                                  fsOrder.shippingAddress,
                                  fsOrder.shippingCity,
                                  fsOrder.shippingCountry,
                                ]
                                  .map((part) => part.trim())
                                  .filter(Boolean)
                                  .join(', ');

                                return (
                                  <>
                                    {/* Transaction Reference & Shipping Address */}
                                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                      <div className="border border-white/10 bg-black p-3.5 space-y-1.5">
                                        <div className="flex items-center gap-2 text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                                          <Receipt className="h-3.5 w-3.5 text-white" />
                                          <span>Transaction Reference</span>
                                        </div>
                                        <p className="font-mono text-xs text-white break-all">
                                          {fsOrder.transactionRef || 'Pending payment verification'}
                                        </p>
                                        <p className="font-mono text-[11px] text-neutral-500">
                                          Order Total: {formatMoney(fsOrder.total, fsOrder.currency)}
                                        </p>
                                      </div>

                                      <div className="border border-white/10 bg-black p-3.5 space-y-1.5">
                                        <div className="flex items-center gap-2 text-[11px] tracking-[0.14em] uppercase text-neutral-400">
                                          <MapPin className="h-3.5 w-3.5 text-white" />
                                          <span>Shipping Address</span>
                                        </div>
                                        {fsOrder.customerName && (
                                          <p className="text-xs font-medium text-white">{fsOrder.customerName}</p>
                                        )}
                                        <p className="text-xs text-neutral-300">
                                          {shippingLine || 'No shipping address stored'}
                                        </p>
                                        {fsOrder.customerPhone && (
                                          <p className="font-mono text-[11px] text-neutral-400">{fsOrder.customerPhone}</p>
                                        )}
                                      </div>
                                    </div>

                                    {/* Full Product List from Firestore */}
                                    <div className="space-y-2.5">
                                      <p className="text-[11px] tracking-[0.16em] uppercase text-neutral-400">
                                        Full Product List ({fsItems.length} {fsItems.length === 1 ? 'item' : 'items'})
                                      </p>
                                      {fsItems.length === 0 ? (
                                        <p className="text-xs text-neutral-500">
                                          No line items found in Firestore for this order yet.
                                        </p>
                                      ) : (
                                        <div className="divide-y divide-white/10 border border-white/10 bg-black">
                                          {fsItems.map((item) => (
                                            <div
                                              key={item.itemId}
                                              className="flex items-center justify-between gap-3 p-3"
                                            >
                                              <div className="flex items-center gap-3 min-w-0">
                                                {item.frontImageUrl ? (
                                                  <img
                                                    {...getResponsiveImageProps(item.frontImageUrl, 'thumb')}
                                                    width={40}
                                                    height={48}
                                                    loading="lazy"
                                                    decoding="async"
                                                    alt={item.name}
                                                    referrerPolicy="no-referrer"
                                                    className="h-12 w-10 shrink-0 border border-white/10 object-cover"
                                                  />
                                                ) : (
                                                  <div className="flex h-12 w-10 shrink-0 items-center justify-center border border-white/10 bg-[#0A0A0A] text-[10px] text-neutral-600">
                                                    ITEM
                                                  </div>
                                                )}
                                                <div className="min-w-0">
                                                  <p className="truncate text-xs font-medium text-white">{item.name}</p>
                                                  <p className="mt-0.5 font-mono text-[11px] text-neutral-400">
                                                    Size: {item.size} · Qty: {item.quantity} ×{' '}
                                                    {formatMoney(item.price, fsOrder.currency)}
                                                  </p>
                                                </div>
                                              </div>
                                              <span className="shrink-0 font-mono text-xs font-medium text-white tabular-nums">
                                                {formatMoney(item.price * item.quantity, fsOrder.currency)}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </>
                                );
                              })()
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
              {/* Customer Information */}
              <section className="lg:col-span-5 border border-white/15 bg-[#070709]/90 p-6 backdrop-blur-md">
                <h2 className="font-display text-2xl text-[#D99A9D]">Customer Information</h2>
                <p className="mt-1 text-xs text-[#BDBDBD]">Saved shipping details for faster CRESCENT checkout.</p>

                {errorMsg && (
                  <div className="mt-4 border border-[#B85C62]/55 bg-[#57282D]/55 p-3 text-xs text-[#D99A9D]">{errorMsg}</div>
                )}
                {saveMsg && (
                  <div className="mt-4 border border-[#B85C62]/55 bg-[#57282D]/45 p-3 text-xs text-[#D99A9D]">{saveMsg}</div>
                )}

                <form onSubmit={handleProfileSave} className="mt-6 space-y-4">
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full border border-white/25 bg-black px-3.5 py-2.5 text-base sm:text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]">
                      Phone
                    </label>
                    <input
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+212 612 345 678"
                      className="w-full border border-white/25 bg-black px-3.5 py-2.5 font-mono text-base sm:text-sm text-white placeholder:text-neutral-500 focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]">
                      Shipping Address
                    </label>
                    <input
                      type="text"
                      value={addressLine}
                      onChange={(e) => setAddressLine(e.target.value)}
                      className="w-full border border-white/25 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]">
                        City
                      </label>
                      <input
                        type="text"
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        className="w-full border border-white/25 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs tracking-[0.14em] uppercase text-[#BDBDBD]">
                        Country
                      </label>
                      <input
                        type="text"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full border border-white/25 bg-black px-3.5 py-2.5 text-sm text-white focus:border-[#B85C62] focus:outline-none"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full min-h-[44px] border border-[#B85C62]/75 bg-[#873D43] px-5 py-2.5 text-xs font-bold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    {loading ? 'Saving...' : 'Save Information'}
                  </button>
                </form>
              </section>

              {/* Order History */}
              <section className="lg:col-span-7 border border-white/15 bg-[#070709]/90 p-6 backdrop-blur-md">
                <div className="flex items-center justify-between border-b border-white/15 pb-4">
                  <h2 className="font-display text-2xl text-[#D99A9D]">Order History</h2>
                  <span className="font-mono text-xs text-[#BDBDBD] tabular-nums">
                    {customerOrders.length} orders
                  </span>
                </div>

                {customerOrders.length === 0 ? (
                  <div className="py-16 text-center">
                    <p className="text-sm text-[#BDBDBD]">You have not placed any orders yet.</p>
                    <button
                      type="button"
                      onClick={() => navigate('/store')}
                      className="mt-5 border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-bold tracking-[0.16em] uppercase text-white hover:bg-[#B85C62]"
                    >
                      Browse Storefront
                    </button>
                  </div>
                ) : (
                  <div className="mt-4 divide-y divide-white/10">
                    {customerOrders.map((order) => {
                      const liveStatus = trackingByOrderId.get(order.id)?.orderStatus || order.order_status;
                      const livePayment = trackingByOrderId.get(order.id)?.paymentStatus || order.payment_status;
                      return (
                        <div key={order.id} className="py-4 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-mono text-sm font-bold text-white">{order.order_number}</span>
                            <span className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                              {formatMoney(order.total, order.currency)}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[#BDBDBD]">
                            <span>{new Date(order.created_at).toLocaleDateString()}</span>
                            <span aria-hidden="true">·</span>
                            <span className="uppercase">Payment: {livePayment}</span>
                            <span aria-hidden="true">·</span>
                            <span className="uppercase">Status: {formatOrderStatusLabel(liveStatus)}</span>
                          </div>
                          <div className="text-xs text-[#BDBDBD]">
                            {order.items.map((item) => `${item.name} (${item.size}) × ${item.quantity}`).join(', ')}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => void handleOpenCustomerReceipt(order.id, order, false)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                            >
                              <Receipt className="h-3.5 w-3.5" />
                              <span>View Receipt</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleOpenCustomerReceipt(order.id, order, true)}
                              className="inline-flex min-h-[34px] items-center gap-1.5 border border-white/25 bg-black px-3 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-neutral-200 transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>PDF</span>
                            </button>
                            {(livePayment === 'pending' || livePayment === 'failed') &&
                              order.payment_method !== 'whatsapp' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    navigate(`/payment/result?orderId=${encodeURIComponent(order.id)}`)
                                  }
                                  className="inline-flex min-h-[34px] items-center border border-[#B85C62]/70 bg-black px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white"
                                >
                                  Complete / Retry Payment
                                </button>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Favorites */}
            <section className="border border-white/15 bg-[#070709]/90 p-6 backdrop-blur-md">
              <div className="flex items-center justify-between border-b border-white/15 pb-4">
                <div className="flex items-center gap-2.5">
                  <Heart className="h-4 w-4 text-[#CE777C]" />
                  <h2 className="font-display text-2xl text-[#D99A9D]">Favorites</h2>
                </div>
                <span className="font-mono text-xs text-[#BDBDBD] tabular-nums">
                  {wishlistProducts.length} {wishlistProducts.length === 1 ? 'piece' : 'pieces'}
                </span>
              </div>

              {wishlistProducts.length === 0 ? (
                <div className="py-12 text-center">
                  <p className="text-sm text-[#BDBDBD]">
                    Your Favorites list is empty. Tap the heart icon on any piece in the storefront to save it here.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('/store')}
                    className="mt-5 border border-[#B85C62]/75 bg-[#873D43] px-5 py-2 text-xs font-bold tracking-[0.16em] uppercase text-white hover:bg-[#B85C62]"
                  >
                    Explore Collection
                  </button>
                </div>
              ) : (
                <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {wishlistProducts.map((product) => {
                    const busy = wishlistBusyId === product.id;
                    const thumb = product.front_image_url || product.back_image_url;
                    return (
                      <div
                        key={product.id}
                        className="flex flex-col justify-between border border-white/15 bg-black/90 p-4"
                      >
                        <div>
                          <button
                            type="button"
                            onClick={() => setSelectedProduct(product)}
                            className="block w-full text-left group"
                          >
                            <div className="relative aspect-[4/5] w-full overflow-hidden border border-white/10 bg-black">
                              {thumb ? (
                                <img
                                  {...getResponsiveImageProps(thumb, 'card')}
                                  width={800}
                                  height={1000}
                                  loading="lazy"
                                  decoding="async"
                                  alt={product.name}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-contain transition-transform duration-500 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-xs uppercase text-neutral-500">
                                  No Image
                                </div>
                              )}
                              {product.sold_out && (
                                <span className="absolute left-3 top-3 border border-[#CE777C]/60 bg-black/90 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.18em] uppercase text-[#D99A9D]">
                                  Sold Out
                                </span>
                              )}
                            </div>
                            <div className="mt-3 space-y-1">
                              <p className="text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                                {product.category}
                              </p>
                              <div className="flex items-baseline justify-between gap-3">
                                <h3 className="text-sm font-medium text-white group-hover:text-[#D99A9D] transition-colors">
                                  {product.name}
                                </h3>
                                <span className="font-mono text-xs font-bold text-[#D99A9D] tabular-nums shrink-0">
                                  {formatMoney(product.price, product.currency)}
                                </span>
                              </div>
                            </div>
                          </button>
                        </div>

                        <div className="mt-4 flex items-center gap-2 pt-3 border-t border-white/10">
                          <button
                            type="button"
                            onClick={() => setSelectedProduct(product)}
                            className="flex-1 min-h-[38px] border border-[#B85C62]/75 bg-[#873D43] px-3 py-2 text-[11px] font-bold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                          >
                            {product.sold_out ? 'View Piece' : 'Select Size'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void toggleWishlist(product)}
                            aria-label={`Remove ${product.name} from Favorites`}
                            className="flex h-[38px] w-[38px] items-center justify-center border border-white/20 text-[#BDBDBD] transition-colors hover:border-[#B85C62] hover:text-white disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <StoreFooter />
      <ReceiptModal order={receiptOrder} onClose={() => setReceiptOrder(null)} />
    </div>
  );
};
