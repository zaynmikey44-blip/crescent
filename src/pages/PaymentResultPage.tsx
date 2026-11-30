import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Printer,
  Receipt as ReceiptIcon,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { ReceiptModal } from '../components/ReceiptModal';
import { StoreFooter } from '../components/StoreFooter';
import { StoreHeader } from '../components/StoreHeader';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest, formatMoney } from '../lib/api';
import { downloadOrderReceiptPdf } from '../lib/receiptPdf';
import type { Order, OrderItem, OrderStatus, PaymentMethod, PaymentStatus } from '../types/crescent';

interface PublicOrderSummary {
  id: string;
  order_number: string;
  items: OrderItem[];
  original_subtotal?: number;
  discount_total?: number;
  shipping_fee?: number;
  free_shipping_applied?: boolean;
  free_shipping_label?: string;
  subtotal: number;
  total: number;
  currency: string;
  payment_method: PaymentMethod;
  payment_provider: string;
  payment_status: PaymentStatus;
  order_status: OrderStatus;
  paytabs_tran_ref: string | null;
  nardopay_tran_ref: string | null;
  shipping_carrier?: string;
  tracking_number?: string;
  failure_reason: string | null;
  paid_at: string | null;
  can_retry: boolean;
  receipt_available?: boolean;
  receipt_token?: string;
  customer_id?: string | null;
  customer_name?: string;
  customer_email?: string;
  customer_phone?: string;
  shipping_address?: string;
  shipping_city?: string;
  shipping_country?: string;
  created_at: string;
}

export const PaymentResultPage: React.FC = () => {
  const { clearCart, setPendingCardCheckout, customerToken, navigate } = useCrescent();
  const [order, setOrder] = useState<PublicOrderSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retryCheckoutUrl, setRetryCheckoutUrl] = useState<string | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const searchParams = new URLSearchParams(window.location.search);
  const orderId = searchParams.get('orderId') || '';
  const queryRetryToken = searchParams.get('rt') || '';

  const getStoredRetryToken = useCallback(
    (id: string): string => {
      if (queryRetryToken) return queryRetryToken;
      if (!id) return '';
      try {
        return window.sessionStorage.getItem(`crescent_retry_${id}`) || '';
      } catch {
        return '';
      }
    },
    [queryRetryToken]
  );

  const fetchOrderStatus = useCallback(
    async (silent = false) => {
      if (!orderId) {
        setErrorMsg('Missing order reference.');
        setLoading(false);
        return null;
      }

      if (!silent) setLoading(true);
      else setRefreshing(true);

      const rt = getStoredRetryToken(orderId);
      const qs = rt ? `?rt=${encodeURIComponent(rt)}` : '';

      try {
        const res = await apiRequest<{ order: PublicOrderSummary }>(
          `/api/payments/order-status/${encodeURIComponent(orderId)}${qs}`,
          { token: customerToken }
        );
        setOrder(res.order);
        setErrorMsg(null);
        if (res.order.payment_status === 'paid') {
          clearCart();
          setPendingCardCheckout(null);
          try {
            window.sessionStorage.removeItem(`crescent_retry_${orderId}`);
          } catch {
            // ignore
          }
        }
        return res.order;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to verify payment status.');
        return null;
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [clearCart, customerToken, getStoredRetryToken, orderId, setPendingCardCheckout]
  );

  useEffect(() => {
    void fetchOrderStatus(false);
  }, [fetchOrderStatus]);

  // Poll automatically while awaiting verified NardoPay webhook confirmation
  const pollCountRef = useRef(0);
  useEffect(() => {
    if (!order || order.payment_status !== 'pending') return;
    if (pollCountRef.current >= 20) return;

    const timer = window.setInterval(() => {
      pollCountRef.current += 1;
      if (pollCountRef.current >= 20) {
        window.clearInterval(timer);
        return;
      }
      void fetchOrderStatus(true);
    }, 3000);

    return () => window.clearInterval(timer);
  }, [order, fetchOrderStatus]);

  const handleRetryPayment = async () => {
    if (!order) return;
    setRetrying(true);
    setErrorMsg(null);
    try {
      const rt = getStoredRetryToken(order.id);
      const res = await apiRequest<{
        mode: 'nardopay_redirect';
        redirectUrl: string;
        orderId: string;
        orderNumber: string;
        retryToken?: string;
      }>('/api/checkout/retry-payment', {
        method: 'POST',
        token: customerToken,
        body: {
          orderId: order.id,
          retryToken: rt || undefined,
        },
      });

      if (res.retryToken) {
        try {
          window.sessionStorage.setItem(`crescent_retry_${res.orderId}`, res.retryToken);
        } catch {
          // ignore
        }
      }

      if (res.redirectUrl) {
        const inIframe = window.self !== window.top;
        if (!inIframe) {
          window.location.href = res.redirectUrl;
          return;
        }
        setRetryCheckoutUrl(res.redirectUrl);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to restart card payment.');
    } finally {
      setRetrying(false);
    }
  };

  const isPaid = order?.payment_status === 'paid';
  const isFailed = order?.payment_status === 'failed';
  const isPending = order?.payment_status === 'pending';
  const isWhatsAppOrder =
    order?.payment_method === 'whatsapp' || order?.payment_provider === 'whatsapp';

  const providerLabel = isWhatsAppOrder
    ? 'WhatsApp Order'
    : order?.payment_provider === 'nardopay' || order?.payment_method === 'nardopay'
      ? 'NardoPay Card Checkout'
      : 'Card Payment';

  const transactionRef = order?.nardopay_tran_ref || order?.paytabs_tran_ref || null;

  const handleOpenReceipt = async (downloadImmediately = false) => {
    if (!order) return;
    setLoadingReceipt(true);
    setErrorMsg(null);
    try {
      const rt = order.receipt_token || getStoredRetryToken(order.id);
      const qs = rt ? `?rt=${encodeURIComponent(rt)}` : '';
      const res = await apiRequest<{ order: Order }>(
        `/api/orders/${encodeURIComponent(order.id)}/receipt${qs}`,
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
      setLoadingReceipt(false);
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col bg-transparent text-white">
      <AtmosphericCanvas intensity="subtle" />
      <StoreHeader />

      <main className="relative z-10 mx-auto flex w-full max-w-xl flex-1 items-center justify-center px-4 py-12">
        {loading ? (
          <div className="w-full border border-[#B85C62]/30 bg-[#070709]/90 p-10 text-center backdrop-blur-md">
            <p className="text-xs tracking-[0.2em] uppercase text-[#BDBDBD]">
              Verifying Payment Status...
            </p>
          </div>
        ) : !order ? (
          <div className="w-full border border-[#B85C62]/45 bg-[#070709]/92 p-8 text-center backdrop-blur-md space-y-4">
            <XCircle className="mx-auto h-10 w-10 text-[#CE777C]" />
            <h1 className="font-display text-3xl text-[#D99A9D]">Verification Error</h1>
            <p className="text-sm text-[#BDBDBD]">{errorMsg || 'Order not found.'}</p>
            <button
              type="button"
              onClick={() => navigate('/store')}
              className="mt-4 border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62]"
            >
              Return to Storefront
            </button>
          </div>
        ) : (
          <div className="w-full border border-[#B85C62]/35 bg-[#070709]/92 p-6 backdrop-blur-md sm:p-8 space-y-6">
            <div className="flex flex-col items-center text-center border-b border-white/15 pb-6">
              {isPaid ? (
                <CheckCircle2 className="mb-3 h-10 w-10 text-[#D99A9D]" />
              ) : isFailed ? (
                <XCircle className="mb-3 h-10 w-10 text-[#CE777C]" />
              ) : (
                <Clock className="mb-3 h-10 w-10 text-[#D99A9D]" />
              )}
              <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#BDBDBD]">
                {providerLabel} ·{' '}
                {isPaid
                  ? 'Payment Verified'
                  : isFailed
                    ? 'Payment Failed / Cancelled'
                    : isWhatsAppOrder || order.order_status === 'awaiting_verification'
                      ? 'Awaiting Owner Verification'
                      : 'Awaiting Webhook Confirmation'}
              </p>
              <h1 className="mt-2 font-display text-3xl sm:text-4xl text-[#D99A9D]">
                {isPaid
                  ? `Order ${order.order_number} Confirmed`
                  : isFailed
                    ? `Order ${order.order_number} Unpaid`
                    : order.order_status === 'awaiting_verification' || isWhatsAppOrder
                      ? `Order ${order.order_number} Awaiting Verification`
                      : `Order ${order.order_number} Pending`}
              </h1>
              {isPending && (
                <p className="mt-2 max-w-md text-xs leading-relaxed text-[#BDBDBD]">
                  {isWhatsAppOrder
                    ? 'Your WhatsApp order is logged as Awaiting Owner Verification. CRESCENT verifies final prices directly against store database records before confirming payment.'
                    : 'We are waiting for verified payment confirmation from NardoPay. If you exited checkout early or cancelled payment, you can retry below.'}
                </p>
              )}
              {isFailed && order.failure_reason && (
                <p className="mt-2 max-w-md text-xs leading-relaxed text-[#BDBDBD]">
                  {order.failure_reason}
                </p>
              )}
              {transactionRef && (
                <p className="mt-2 font-mono text-xs text-[#BDBDBD]">
                  {isWhatsAppOrder ? 'Reference' : 'NardoPay Ref'}: {transactionRef}
                </p>
              )}
            </div>

            {errorMsg && (
              <div className="border border-[#B85C62]/55 bg-[#57282D]/55 p-3 text-xs text-[#D99A9D]">{errorMsg}</div>
            )}

            <div className="space-y-3 text-sm">
              {order.items.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between text-white/90">
                  <span>
                    {item.name} ({item.size}) × {item.quantity}
                  </span>
                  <span className="font-mono font-semibold text-[#D99A9D] tabular-nums">
                    {formatMoney(item.price * item.quantity, order.currency)}
                  </span>
                </div>
              ))}
              {(order.discount_total || 0) > 0 && (
                <div className="flex items-center justify-between text-[#D99A9D]">
                  <span>Discount Savings</span>
                  <span className="font-mono font-semibold tabular-nums">
                    -{formatMoney(order.discount_total || 0, order.currency)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between border-t border-white/15 pt-3 text-[#BDBDBD]">
                <span>Product subtotal</span>
                <span className="font-mono font-semibold text-[#D99A9D] tabular-nums">
                  {formatMoney(order.subtotal, order.currency)}
                </span>
              </div>
              <div className="flex items-center justify-between text-[#BDBDBD]">
                <span>Shipping</span>
                <span className="font-mono font-semibold uppercase text-[#D99A9D] tabular-nums">
                  {order.free_shipping_applied
                    ? order.free_shipping_label || 'Free Shipping'
                    : Number(order.shipping_fee || 0) > 0
                      ? formatMoney(order.shipping_fee!, order.currency)
                      : 'Standard'}
                </span>
              </div>
              <div className="flex items-center justify-between text-[#BDBDBD]">
                <span>Taxes (where applicable)</span>
                <span className="font-mono tabular-nums">{formatMoney(0, order.currency)}</span>
              </div>
              <div className="flex items-center justify-between border-t border-white/15 pt-3 font-bold text-white">
                <span>Final total ({order.payment_status.toUpperCase()})</span>
                <span className="font-mono text-base font-bold text-[#D99A9D] tabular-nums">
                  {formatMoney(order.total, order.currency)}
                </span>
              </div>
              {(order.shipping_carrier || order.tracking_number) && (
                <div className="border-t border-white/10 pt-3 text-xs text-[#BDBDBD] space-y-1">
                  {order.shipping_carrier && <p>Carrier: {order.shipping_carrier}</p>}
                  {order.tracking_number && (
                    <p className="font-mono text-[#D99A9D]">Tracking Number: {order.tracking_number}</p>
                  )}
                </div>
              )}
              {order.free_shipping_applied && (
                <p className="text-[11px] leading-relaxed text-[#BDBDBD]/80">
                  {order.free_shipping_label || 'Free Shipping'} from Morocco. International customs duties and import taxes may apply depending on destination.
                </p>
              )}
            </div>

            {order.receipt_available && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 border-t border-white/10 pt-4">
                <button
                  type="button"
                  disabled={loadingReceipt}
                  onClick={() => void handleOpenReceipt(false)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 border border-[#B85C62]/70 bg-black px-4 py-2.5 text-xs font-semibold tracking-[0.16em] uppercase text-[#D99A9D] transition-colors hover:bg-[#873D43] hover:text-white disabled:opacity-50"
                >
                  <ReceiptIcon className="h-3.5 w-3.5" />
                  <Printer className="h-3.5 w-3.5" />
                  <span>{loadingReceipt ? 'Loading Receipt...' : 'View / Print Receipt'}</span>
                </button>
                <button
                  type="button"
                  disabled={loadingReceipt}
                  onClick={() => void handleOpenReceipt(true)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 border border-white/25 bg-black px-4 py-2.5 text-xs font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Download PDF Receipt</span>
                </button>
              </div>
            )}

            {!isPaid && retryCheckoutUrl && (
              <a
                href={retryCheckoutUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex w-full min-h-[46px] items-center justify-center gap-2 border border-[#B85C62]/75 bg-[#873D43] px-5 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62]"
              >
                <span>Open NardoPay Checkout</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}

            {!isPaid && (
              <div className="flex flex-col gap-3 sm:flex-row">
                {order.can_retry && !isWhatsAppOrder && (
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => void handleRetryPayment()}
                    className="flex-1 min-h-[46px] border border-[#B85C62]/75 bg-[#873D43] px-5 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                  >
                    {retrying ? 'Creating Checkout Link...' : 'Retry Card Payment'}
                  </button>
                )}
                {isPending && (
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void fetchOrderStatus(true)}
                    className="inline-flex flex-1 min-h-[46px] items-center justify-center gap-2 border border-white/30 bg-black px-5 py-3 text-xs tracking-[0.18em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                    <span>{refreshing ? 'Checking...' : 'Check Status'}</span>
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => navigate('/store')}
                className={`flex-1 min-h-[46px] px-5 py-3 text-xs font-bold tracking-[0.18em] uppercase ${
                  isPaid
                    ? 'border border-[#B85C62]/75 bg-[#873D43] text-white hover:bg-[#B85C62]'
                    : 'border border-[#B85C62]/65 bg-black text-[#D99A9D] hover:bg-[#873D43] hover:text-white'
                }`}
              >
                {isFailed ? 'Return to Store' : 'Continue Exploring'}
              </button>
              <button
                type="button"
                onClick={() => navigate('/account')}
                className="flex-1 min-h-[46px] border border-white/25 bg-black px-5 py-3 text-xs tracking-[0.18em] uppercase text-white hover:border-[#B85C62] hover:text-[#D99A9D]"
              >
                Customer Account
              </button>
            </div>
          </div>
        )}
      </main>

      <StoreFooter />
      <ReceiptModal order={receiptOrder} onClose={() => setReceiptOrder(null)} />
    </div>
  );
};
