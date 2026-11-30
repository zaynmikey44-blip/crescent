import { jsPDF } from 'jspdf';
import { formatMoney } from './api';
import type { Order } from '../types/crescent';

const CRESCENT_LOGO_PNG =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.png';

function loadImageAsDataUrl(
  src: string,
  opts: { invertLightOnDark?: boolean; timeoutMs?: number } = {}
): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (!src || typeof window === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;

    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, opts.timeoutMs ?? 2000);

    img.onload = () => {
      window.clearTimeout(timer);
      if (settled) return;
      settled = true;
      try {
        const w = Math.max(1, img.naturalWidth || 320);
        const h = Math.max(1, img.naturalHeight || 180);
        const maxDim = 420;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        if (opts.invertLightOnDark) {
          ctx.filter = 'invert(1) brightness(1.22) contrast(1.18)';
        }
        ctx.drawImage(img, 0, 0, cw, ch);
        const dataUrl = canvas.toDataURL('image/png');
        resolve({ dataUrl, width: cw, height: ch });
      } catch {
        resolve(null);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };

    img.src = src;
  });
}

export function formatReceiptPaymentMethod(method?: string, provider?: string): string {
  const m = (method || '').toLowerCase();
  const p = (provider || '').toLowerCase();
  if (m === 'whatsapp' || p === 'whatsapp') return 'WhatsApp Order';
  if (m === 'nardopay' || p === 'nardopay') return 'NardoPay Card (Visa / Mastercard)';
  if (m === 'stripe' || p === 'stripe') return 'Card Payment (Stripe)';
  if (m === 'card_paytabs' || p === 'paytabs') return 'Card Payment (PayTabs)';
  return method ? method.toUpperCase() : 'Card Checkout';
}

export function formatReceiptPaymentStatus(status?: string): string {
  switch ((status || '').toLowerCase()) {
    case 'paid':
      return 'PAID';
    case 'failed':
      return 'FAILED';
    case 'refunded':
      return 'REFUNDED';
    default:
      return 'PENDING';
  }
}

export async function downloadOrderReceiptPdf(order: Order): Promise<void> {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentW = pageW - margin * 2;
  const currency = (order.currency || 'MAD').trim().toUpperCase();

  const [logoAsset, ...itemImages] = await Promise.all([
    loadImageAsDataUrl(CRESCENT_LOGO_PNG, { invertLightOnDark: true, timeoutMs: 1800 }),
    ...order.items.slice(0, 12).map((item) =>
      item.front_image_url
        ? loadImageAsDataUrl(item.front_image_url, { timeoutMs: 1800 })
        : Promise.resolve(null)
    ),
  ]);

  // Top CRESCENT Obsidian Masthead
  doc.setFillColor(7, 7, 9);
  doc.rect(0, 0, pageW, 38, 'F');

  // Subtle Crimson Brand Accent Line
  doc.setFillColor(135, 61, 67);
  doc.rect(0, 38, pageW, 1.4, 'F');

  if (logoAsset) {
    const logoH = 15;
    const logoW = Math.min(46, (logoAsset.width / Math.max(1, logoAsset.height)) * logoH);
    doc.addImage(logoAsset.dataUrl, 'PNG', margin, 8, logoW, logoH);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(189, 189, 189);
    doc.text('CASABLANCA, MOROCCO · OFFICIAL ORDER RECEIPT', margin, 29.5);
  } else {
    doc.setFont('times', 'bold');
    doc.setFontSize(22);
    doc.setTextColor(255, 255, 255);
    doc.text('CRESCENT', margin, 18);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(189, 189, 189);
    doc.text('CASABLANCA, MOROCCO · OFFICIAL ORDER RECEIPT', margin, 26);
  }

  // Receipt Title + Order # on right side of masthead
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(217, 154, 157);
  doc.text('ORDER RECEIPT', pageW - margin, 14, { align: 'right' });

  doc.setFont('courier', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(255, 255, 255);
  doc.text(order.order_number || order.id, pageW - margin, 21, { align: 'right' });

  const orderDateText = (() => {
    const d = new Date(order.created_at);
    return Number.isNaN(d.getTime())
      ? order.created_at
      : d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
  })();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(189, 189, 189);
  doc.text(`Date: ${orderDateText}`, pageW - margin, 29.5, { align: 'right' });

  let y = 49;

  // Two-column info cards: Customer / Delivery & Payment Info
  const colGap = 6;
  const colW = (contentW - colGap) / 2;

  doc.setDrawColor(225, 225, 228);
  doc.setFillColor(248, 248, 250);
  doc.rect(margin, y, colW, 34, 'FD');
  doc.rect(margin + colW + colGap, y, colW, 34, 'FD');

  // Left card: Customer
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(135, 61, 67);
  doc.text('BILLED & DELIVERED TO', margin + 4, y + 6);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(17, 17, 19);
  doc.text((order.customer_name || 'CRESCENT Client').slice(0, 42), margin + 4, y + 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(75, 75, 82);
  const addressParts = [order.shipping_address, order.shipping_city, order.shipping_country]
    .map((p) => (p || '').trim())
    .filter(Boolean)
    .join(', ');
  const wrappedAddr = doc.splitTextToSize(addressParts || 'Address pending verification', colW - 8);
  doc.text(wrappedAddr.slice(0, 2), margin + 4, y + 18);
  const contactLine = [order.customer_phone, order.customer_email].filter(Boolean).join(' · ');
  doc.text(contactLine.slice(0, 46), margin + 4, y + 29.5);

  // Right card: Payment Details
  const rightX = margin + colW + colGap + 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(135, 61, 67);
  doc.text('PAYMENT & ORDER SUMMARY', rightX, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(65, 65, 72);
  doc.text('Method:', rightX, y + 12.5);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(17, 17, 19);
  doc.text(
    formatReceiptPaymentMethod(order.payment_method, order.payment_provider).slice(0, 30),
    rightX + 18,
    y + 12.5
  );

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(65, 65, 72);
  doc.text('Payment:', rightX, y + 18.5);
  doc.setFont('courier', 'bold');
  doc.setTextColor(135, 61, 67);
  doc.text(formatReceiptPaymentStatus(order.payment_status), rightX + 18, y + 18.5);

  const tranRef = order.nardopay_tran_ref || order.paytabs_tran_ref || '';
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(65, 65, 72);
  doc.text(tranRef ? 'Tx Ref:' : 'Status:', rightX, y + 24.5);
  doc.setFont('courier', 'normal');
  doc.setTextColor(17, 17, 19);
  doc.text(
    (tranRef || order.order_status.replace(/_/g, ' ').toUpperCase()).slice(0, 30),
    rightX + 18,
    y + 24.5
  );

  if (order.paid_at) {
    const pd = new Date(order.paid_at);
    const paidTxt = Number.isNaN(pd.getTime())
      ? order.paid_at
      : pd.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(95, 95, 102);
    doc.text(`Paid: ${paidTxt}`, rightX, y + 29.8);
  }

  y += 42;

  // Table Header
  doc.setFillColor(18, 18, 22);
  doc.rect(margin, y, contentW, 8, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(255, 255, 255);
  doc.text('GARMENT', margin + 3, y + 5.2);
  doc.text('SIZE / QTY', margin + 104, y + 5.2);
  doc.text('UNIT PRICE', margin + 144, y + 5.2, { align: 'right' });
  doc.text('TOTAL', margin + contentW - 3, y + 5.2, { align: 'right' });
  y += 8;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageH - 22) {
      doc.addPage();
      y = 18;
    }
  };

  // Line Items
  order.items.forEach((item, idx) => {
    const rowH = 18;
    ensureSpace(rowH + 2);

    if (idx % 2 === 1) {
      doc.setFillColor(250, 250, 251);
      doc.rect(margin, y, contentW, rowH, 'F');
    }
    doc.setDrawColor(232, 232, 236);
    doc.line(margin, y + rowH, margin + contentW, y + rowH);

    const imgData = idx < itemImages.length ? itemImages[idx] : null;
    if (imgData) {
      doc.setDrawColor(220, 220, 224);
      doc.rect(margin + 2.5, y + 2.2, 12, 13.5, 'S');
      doc.addImage(imgData.dataUrl, 'PNG', margin + 3, y + 2.7, 11, 12.5);
    }

    const textStartX = imgData ? margin + 17.5 : margin + 3;
    const itemName = (item.name || 'CRESCENT Piece').slice(0, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(17, 17, 19);
    doc.text(itemName, textStartX, y + 7.5);

    const hasDiscount =
      typeof item.original_price === 'number' && item.original_price > Number(item.price);
    const discountPct =
      item.discount_percent && item.discount_percent >= 1
        ? item.discount_percent
        : hasDiscount
          ? Math.round(((item.original_price! - item.price) / item.original_price!) * 100)
          : 0;

    if (hasDiscount) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(135, 61, 67);
      doc.text(
        `Orig: ${formatMoney(item.original_price!, currency)}${discountPct >= 1 ? ` (-${discountPct}%)` : ''}`,
        textStartX,
        y + 13
      );
    }

    doc.setFont('courier', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(55, 55, 62);
    doc.text(`${item.size || 'OS'} × ${item.quantity}`, margin + 104, y + 10);

    doc.setFont('courier', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(55, 55, 62);
    doc.text(formatMoney(item.price, currency), margin + 144, y + 10, { align: 'right' });

    const lineTotal =
      typeof item.line_total === 'number'
        ? item.line_total
        : Math.round(Number(item.price) * Math.max(1, Number(item.quantity || 1)) * 100) / 100;
    doc.setFont('courier', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(17, 17, 19);
    doc.text(formatMoney(lineTotal, currency), margin + contentW - 3, y + 10, { align: 'right' });

    y += rowH;
  });

  y += 8;
  ensureSpace(46);

  // Totals Card
  const summaryW = 86;
  const summaryX = margin + contentW - summaryW;
  const discountTotal = Math.max(0, Number(order.discount_total || 0));
  const originalSubtotal =
    typeof order.original_subtotal === 'number' && order.original_subtotal > order.subtotal
      ? order.original_subtotal
      : order.subtotal + discountTotal;
  const shippingFee = Math.max(0, Number(order.shipping_fee || 0));
  const freeShippingApplied = Boolean(order.free_shipping_applied);
  const freeShippingLabel = (order.free_shipping_label || '').trim() || 'Free Shipping';

  doc.setDrawColor(225, 225, 230);
  doc.setFillColor(248, 248, 250);
  const boxHeight = discountTotal > 0 ? 44 : 33;
  doc.rect(summaryX, y, summaryW, boxHeight, 'FD');

  let sy = y + 6.5;
  if (discountTotal > 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 100, 108);
    doc.text('Original Subtotal', summaryX + 4, sy);
    doc.setFont('courier', 'normal');
    doc.text(formatMoney(originalSubtotal, currency), summaryX + summaryW - 4, sy, { align: 'right' });
    sy += 5.5;

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(135, 61, 67);
    doc.text('Discount Savings', summaryX + 4, sy);
    doc.setFont('courier', 'bold');
    doc.text(`-${formatMoney(discountTotal, currency)}`, summaryX + summaryW - 4, sy, { align: 'right' });
    sy += 5.5;
  }

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(65, 65, 72);
  doc.text('Merchandise Subtotal', summaryX + 4, sy);
  doc.setFont('courier', 'normal');
  doc.setTextColor(17, 17, 19);
  doc.text(formatMoney(order.subtotal, currency), summaryX + summaryW - 4, sy, { align: 'right' });
  sy += 6;

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(65, 65, 72);
  doc.text('Shipping', summaryX + 4, sy);
  if (freeShippingApplied) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(135, 61, 67);
    doc.text(
      `${freeShippingLabel} (${formatMoney(0, currency)})`,
      summaryX + summaryW - 4,
      sy,
      { align: 'right' }
    );
  } else {
    doc.setFont('courier', 'normal');
    doc.setTextColor(17, 17, 19);
    doc.text(formatMoney(shippingFee, currency), summaryX + summaryW - 4, sy, { align: 'right' });
  }
  sy += 5;

  doc.setDrawColor(200, 200, 208);
  doc.line(summaryX + 4, sy, summaryX + summaryW - 4, sy);
  sy += 6.5;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(17, 17, 19);
  doc.text('FINAL TOTAL', summaryX + 4, sy);
  doc.setFont('courier', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(135, 61, 67);
  doc.text(formatMoney(order.total, currency), summaryX + summaryW - 4, sy, { align: 'right' });

  // Shipping & Free Shipping notice on left of totals
  if (freeShippingApplied) {
    doc.setDrawColor(184, 92, 98);
    doc.setFillColor(253, 245, 246);
    doc.rect(margin, y, contentW - summaryW - 6, 16, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(135, 61, 67);
    doc.text(`SHIPPING BENEFIT: ${freeShippingLabel.toUpperCase()}`, margin + 4, y + 6.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(80, 80, 86);
    doc.text('Complimentary shipping from Casablanca, Morocco applied.', margin + 4, y + 11.8);
  } else if (order.shipping_carrier || order.tracking_number) {
    doc.setDrawColor(225, 225, 230);
    doc.setFillColor(248, 248, 250);
    doc.rect(margin, y, contentW - summaryW - 6, 16, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(17, 17, 19);
    doc.text('DISPATCH INFORMATION', margin + 4, y + 6.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(80, 80, 86);
    doc.text(
      [order.shipping_carrier, order.tracking_number].filter(Boolean).join(' · ') || 'Standard Shipping',
      margin + 4,
      y + 11.8
    );
  }

  // Footer
  doc.setDrawColor(230, 230, 234);
  doc.line(margin, pageH - 18, pageW - margin, pageH - 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(115, 115, 122);
  doc.text(
    'CRESCENT · Independent Casablanca Fashion House · Support: CRESCENTCLUB012@GMAIL.COM',
    pageW / 2,
    pageH - 11.5,
    { align: 'center' }
  );

  const safeNum = (order.order_number || order.id).replace(/[^a-zA-Z0-9_-]/g, '-');
  doc.save(`CRESCENT-Receipt-${safeNum}.pdf`);
}
