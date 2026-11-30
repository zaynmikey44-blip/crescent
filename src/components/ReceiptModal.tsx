import React, { useEffect, useState } from 'react';
import { Download, Printer, Receipt as ReceiptIcon, X } from 'lucide-react';
import { formatMoney } from '../lib/api';
import { getResponsiveImageProps } from '../lib/media';
import {
  downloadOrderReceiptPdf,
  formatReceiptPaymentMethod,
  formatReceiptPaymentStatus,
} from '../lib/receiptPdf';
import type { Order } from '../types/crescent';

const LOGO_WEBP_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.webp';
const LOGO_PNG_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.png';

interface ReceiptModalProps {
  order: Order | null;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({ order, onClose }) => {
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => {
    if (!order) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [order, onClose]);

  if (!order) return null;

  const currency = (order.currency || 'MAD').trim().toUpperCase();
  const discountTotal = Math.max(0, Number(order.discount_total || 0));
  const originalSubtotal =
    typeof order.original_subtotal === 'number' && order.original_subtotal > order.subtotal
      ? order.original_subtotal
      : order.subtotal + discountTotal;
  const shippingFee = Math.max(0, Number(order.shipping_fee || 0));
  const freeShippingApplied = Boolean(order.free_shipping_applied);
  const freeShippingLabel = (order.free_shipping_label || '').trim() || 'Free Shipping';
  const tranRef = order.nardopay_tran_ref || order.paytabs_tran_ref || '';

  const addressLine = [order.shipping_address, order.shipping_city, order.shipping_country]
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(', ');

  const formattedOrderDate = (() => {
    const parsed = new Date(order.created_at);
    return Number.isNaN(parsed.getTime())
      ? order.created_at
      : parsed.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  })();

  const formattedPaidDate = order.paid_at
    ? (() => {
        const parsed = new Date(order.paid_at);
        return Number.isNaN(parsed.getTime())
          ? order.paid_at
          : parsed.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
      })()
    : null;

  const handlePrint = () => {
    document.body.classList.add('crescent-printing-receipt');
    const cleanup = () => {
      document.body.classList.remove('crescent-printing-receipt');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    window.setTimeout(cleanup, 1500);
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setPdfError(null);
    try {
      await downloadOrderReceiptPdf(order);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : 'Unable to generate PDF receipt.');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/82 p-3 backdrop-blur-md sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Receipt ${order.order_number}`}
    >
      <div className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden border border-[#B85C62]/45 bg-[#0A0A0D] shadow-[0_24px_90px_rgba(0,0,0,0.95)]">
        {/* Action Toolbar */}
        <div className="crescent-no-print flex flex-wrap items-center justify-between gap-3 border-b border-white/15 bg-[#070709] px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2 text-xs tracking-[0.16em] uppercase text-[#D99A9D]">
            <ReceiptIcon className="h-4 w-4" />
            <span className="font-mono font-semibold">{order.order_number}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex min-h-[36px] items-center gap-1.5 border border-white/25 bg-black px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Print</span>
            </button>
            <button
              type="button"
              disabled={downloadingPdf}
              onClick={() => void handleDownloadPdf()}
              className="inline-flex min-h-[36px] items-center gap-1.5 border border-[#B85C62]/75 bg-[#873D43] px-3.5 py-1.5 text-[11px] font-bold tracking-[0.14em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>{downloadingPdf ? 'Generating PDF...' : 'Download PDF'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close receipt"
              className="flex h-9 w-9 items-center justify-center border border-white/20 text-neutral-300 transition-colors hover:border-[#B85C62] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {pdfError && (
          <div className="crescent-no-print border-b border-[#B85C62]/45 bg-[#57282D]/60 px-6 py-2 text-xs text-[#D99A9D]">
            {pdfError}
          </div>
        )}

        {/* Scrollable Editorial Receipt Sheet */}
        <div className="flex-1 overflow-y-auto bg-[#141418] p-3 sm:p-6">
          <article
            id="crescent-print-receipt"
            className="mx-auto w-full max-w-[740px] border border-zinc-200 bg-white text-zinc-900 shadow-lg"
          >
            {/* Masthead */}
            <header className="flex flex-col gap-4 border-b-2 border-[#873D43] bg-[#070709] px-6 py-6 text-white sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1.5">
                <picture>
                  <source srcSet={LOGO_WEBP_SRC} type="image/webp" />
                  <img
                    src={LOGO_PNG_SRC}
                    alt="CRESCENT"
                    width={160}
                    height={90}
                    className="crescent-logo-silver h-10 w-auto object-contain"
                  />
                </picture>
                <p className="font-mono text-[10px] tracking-[0.18em] uppercase text-neutral-400">
                  Casablanca, Morocco · Official Order Receipt
                </p>
              </div>

              <div className="text-left sm:text-right space-y-1">
                <p className="font-mono text-[10px] font-bold tracking-[0.18em] uppercase text-[#D99A9D]">
                  Receipt No.
                </p>
                <p className="font-mono text-lg font-bold tracking-wider text-white">
                  {order.order_number}
                </p>
                <p className="text-xs text-neutral-300">Issued {formattedOrderDate}</p>
              </div>
            </header>

            <div className="p-6 space-y-6">
              {/* Customer & Payment Grid */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="border border-zinc-200 bg-zinc-50 p-4 space-y-1">
                  <p className="text-[10px] font-bold tracking-[0.16em] uppercase text-[#873D43]">
                    Customer &amp; Delivery Details
                  </p>
                  <p className="text-sm font-semibold text-zinc-900">
                    {order.customer_name || 'CRESCENT Client'}
                  </p>
                  {order.customer_email && (
                    <p className="text-xs text-zinc-600 break-all">{order.customer_email}</p>
                  )}
                  {order.customer_phone && (
                    <p className="font-mono text-xs text-zinc-700">{order.customer_phone}</p>
                  )}
                  <p className="pt-1 text-xs leading-relaxed text-zinc-600">
                    {addressLine || 'Delivery address recorded on order'}
                  </p>
                </div>

                <div className="border border-zinc-200 bg-zinc-50 p-4 space-y-1.5 text-xs">
                  <p className="text-[10px] font-bold tracking-[0.16em] uppercase text-[#873D43]">
                    Payment &amp; Fulfillment
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-500">Payment Method</span>
                    <span className="font-medium text-zinc-900 text-right">
                      {formatReceiptPaymentMethod(order.payment_method, order.payment_provider)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-500">Payment Status</span>
                    <span
                      className={`border px-2 py-0.5 font-mono text-[10px] font-bold tracking-[0.12em] uppercase ${
                        order.payment_status === 'paid'
                          ? 'border-[#873D43] bg-[#873D43] text-white'
                          : 'border-zinc-300 bg-white text-zinc-800'
                      }`}
                    >
                      {formatReceiptPaymentStatus(order.payment_status)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-500">Order Status</span>
                    <span className="font-mono text-[11px] uppercase text-zinc-800">
                      {order.order_status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  {tranRef && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-500">Transaction Ref</span>
                      <span className="font-mono text-[11px] text-zinc-900 break-all text-right">
                        {tranRef}
                      </span>
                    </div>
                  )}
                  {formattedPaidDate && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-zinc-500">Paid Date</span>
                      <span className="text-zinc-700 text-right">{formattedPaidDate}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Line Items Table */}
              <div className="overflow-x-auto border border-zinc-200">
                <table className="w-full min-w-[460px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-200 bg-zinc-900 text-[10px] font-bold tracking-[0.16em] uppercase text-white">
                      <th className="px-3.5 py-2.5">Piece</th>
                      <th className="px-3 py-2.5">Size / Qty</th>
                      <th className="px-3 py-2.5 text-right">Unit Price</th>
                      <th className="px-3.5 py-2.5 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200">
                    {order.items.map((item, idx) => {
                      const hasItemDiscount =
                        typeof item.original_price === 'number' &&
                        item.original_price > Number(item.price);
                      const pct =
                        item.discount_percent && item.discount_percent >= 1
                          ? item.discount_percent
                          : hasItemDiscount
                            ? Math.round(
                                ((item.original_price! - item.price) / item.original_price!) * 100
                              )
                            : 0;
                      const lineTotal =
                        typeof item.line_total === 'number'
                          ? item.line_total
                          : Math.round(
                              Number(item.price) * Math.max(1, Number(item.quantity || 1)) * 100
                            ) / 100;

                      return (
                        <tr key={`${item.productId}-${item.size}-${idx}`} className="align-middle">
                          <td className="px-3.5 py-3">
                            <div className="flex items-center gap-3">
                              {item.front_image_url ? (
                                <img
                                  {...getResponsiveImageProps(item.front_image_url, 'thumb')}
                                  width={44}
                                  height={52}
                                  alt={item.name}
                                  referrerPolicy="no-referrer"
                                  className="h-13 w-11 shrink-0 border border-zinc-200 bg-zinc-100 object-contain p-0.5"
                                />
                              ) : (
                                <div className="flex h-13 w-11 shrink-0 items-center justify-center border border-zinc-200 bg-zinc-100 font-mono text-[9px] text-zinc-400">
                                  CR
                                </div>
                              )}
                              <div>
                                <p className="font-semibold text-zinc-900">{item.name}</p>
                                {hasItemDiscount && pct >= 1 && (
                                  <p className="mt-0.5 font-mono text-[10px] text-[#873D43]">
                                    Discount Applied (-{pct}%)
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 py-3 font-mono text-zinc-700">
                            {item.size} × {item.quantity}
                          </td>
                          <td className="px-3 py-3 text-right font-mono tabular-nums">
                            <div className="font-medium text-zinc-900">
                              {formatMoney(item.price, currency)}
                            </div>
                            {hasItemDiscount && (
                              <div className="text-[10px] text-zinc-400 line-through">
                                {formatMoney(item.original_price!, currency)}
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right font-mono font-bold text-zinc-900 tabular-nums">
                            {formatMoney(lineTotal, currency)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Financial Summary & Shipping Status */}
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex-1 space-y-2">
                  {freeShippingApplied ? (
                    <div className="border border-[#B85C62]/45 bg-[#FDF5F6] p-3.5 text-xs">
                      <p className="font-mono text-[10px] font-bold tracking-[0.16em] uppercase text-[#873D43]">
                        Shipping Status: {freeShippingLabel}
                      </p>
                      <p className="mt-1 text-zinc-600">
                        Complimentary delivery from Casablanca, Morocco applied to this order.
                      </p>
                    </div>
                  ) : (
                    <div className="border border-zinc-200 bg-zinc-50 p-3.5 text-xs text-zinc-600">
                      <p className="font-mono text-[10px] font-bold tracking-[0.16em] uppercase text-zinc-700">
                        Shipping Summary
                      </p>
                      <p className="mt-1">
                        {shippingFee > 0
                          ? `Standard shipping charge: ${formatMoney(shippingFee, currency)}`
                          : 'Standard shipping arranged from Casablanca, Morocco.'}
                      </p>
                    </div>
                  )}

                  {(order.shipping_carrier || order.tracking_number) && (
                    <div className="border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-700">
                      {order.shipping_carrier && <span>Carrier: {order.shipping_carrier}</span>}
                      {order.shipping_carrier && order.tracking_number && <span> · </span>}
                      {order.tracking_number && (
                        <span className="font-mono font-semibold text-zinc-900">
                          Tracking: {order.tracking_number}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div className="w-full sm:w-72 border border-zinc-200 bg-zinc-50 p-4 space-y-2 text-xs">
                  {discountTotal > 0 && (
                    <>
                      <div className="flex items-center justify-between text-zinc-500">
                        <span>Original Subtotal</span>
                        <span className="font-mono tabular-nums line-through">
                          {formatMoney(originalSubtotal, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between font-medium text-[#873D43]">
                        <span>Discount Savings</span>
                        <span className="font-mono tabular-nums">
                          -{formatMoney(discountTotal, currency)}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="flex items-center justify-between text-zinc-700">
                    <span>Merchandise Subtotal</span>
                    <span className="font-mono font-medium tabular-nums text-zinc-900">
                      {formatMoney(order.subtotal, currency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-zinc-700">
                    <span>Shipping</span>
                    {freeShippingApplied ? (
                      <span className="font-mono font-bold text-[#873D43]">
                        {freeShippingLabel} ({formatMoney(0, currency)})
                      </span>
                    ) : (
                      <span className="font-mono font-medium tabular-nums text-zinc-900">
                        {formatMoney(shippingFee, currency)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between border-t border-zinc-300 pt-2.5 text-sm font-bold text-zinc-900">
                    <span>Final Total</span>
                    <span className="font-mono text-base font-bold text-[#873D43] tabular-nums">
                      {formatMoney(order.total, currency)}
                    </span>
                  </div>
                </div>
              </div>

              <footer className="border-t border-zinc-200 pt-4 text-center text-[11px] text-zinc-500">
                Thank you for ordering with CRESCENT · Casablanca, Morocco · Questions? Contact CRESCENTCLUB012@GMAIL.COM
              </footer>
            </div>
          </article>
        </div>
      </div>
    </div>
  );
};
