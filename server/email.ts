import nodemailer from 'nodemailer';
import type { Order } from '../src/types/crescent.ts';

export interface EmailConfigStatus {
  configured: boolean;
  provider: 'resend' | 'smtp' | null;
}

export interface SendOrderEmailResult {
  sent: boolean;
  provider?: 'resend' | 'smtp';
  messageId?: string;
  skippedReason?: string;
  error?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function isValidEmailAddress(email: string): boolean {
  const clean = email.trim();
  if (!clean || clean.length > 254 || /[\r\n]/.test(clean)) return false;
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(clean);
}

function formatAmount(amount: number, currency: string): string {
  const numeric = Number(amount);
  const safeNum = Number.isFinite(numeric) ? numeric.toFixed(2) : '0.00';
  const cleanCurrency = (currency || 'MAD').trim().toUpperCase().slice(0, 6);
  return `${safeNum} ${cleanCurrency}`;
}

export function getEmailNotificationConfig(): EmailConfigStatus {
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  if (resendApiKey) {
    return { configured: true, provider: 'resend' };
  }

  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const smtpHost =
    (process.env.SMTP_HOST || '').trim() ||
    (smtpUser.toLowerCase().endsWith('@gmail.com') ? 'smtp.gmail.com' : '');

  if (smtpHost && smtpUser && smtpPass) {
    return { configured: true, provider: 'smtp' };
  }

  return { configured: false, provider: null };
}

function buildOrderPaidEmailContent(order: Order): {
  subject: string;
  html: string;
  text: string;
} {
  const orderNumber = sanitizeHeaderValue(order.order_number || order.id);
  const customerName = order.customer_name?.trim() || 'CRESCENT Client';
  const currency = (order.currency || 'MAD').trim().toUpperCase();
  const tranRef = order.nardopay_tran_ref || order.paytabs_tran_ref || 'Verified';
  const paidDate = order.paid_at || order.updated_at || new Date().toISOString();
  const formattedPaidDate = (() => {
    const parsed = new Date(paidDate);
    return Number.isNaN(parsed.getTime()) ? paidDate : parsed.toUTCString();
  })();

  const subject = `CRESCENT — Order ${orderNumber} Payment Confirmed`;

  const itemsHtml = order.items
    .map((item) => {
      const lineTotal = formatAmount(Number(item.price) * Number(item.quantity), currency);
      return `
        <tr>
          <td style="padding:12px 0;border-bottom:1px solid #222222;color:#ffffff;font-size:14px;">
            ${escapeHtml(item.name)} <span style="color:#999999;">(${escapeHtml(item.size)}) &times; ${Number(item.quantity)}</span>
          </td>
          <td style="padding:12px 0;border-bottom:1px solid #222222;color:#ffffff;font-size:14px;text-align:right;font-family:monospace;">
            ${escapeHtml(lineTotal)}
          </td>
        </tr>`;
    })
    .join('');

  const itemsText = order.items
    .map(
      (item) =>
        `- ${item.name} (${item.size}) x ${item.quantity}: ${formatAmount(
          Number(item.price) * Number(item.quantity),
          currency
        )}`
    )
    .join('\n');

  const shippingLine = [order.shipping_address, order.shipping_city, order.shipping_country]
    .map((part) => (part || '').trim())
    .filter(Boolean)
    .join(', ');

  const shippingFeeVal = Math.max(0, Number(order.shipping_fee || 0));
  const freeShippingApplied = order.free_shipping_applied !== false && shippingFeeVal === 0;
  const freeShippingLabel = (order.free_shipping_label || '').trim() || 'Free Shipping';
  const shippingDisplay = freeShippingApplied
    ? `${freeShippingLabel} (0.00 ${currency})`
    : formatAmount(shippingFeeVal, currency);

  const discountVal = Math.max(0, Number(order.discount_total || 0));
  const subtotalFormatted = formatAmount(order.subtotal, currency);
  const totalFormatted = formatAmount(order.total, currency);

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background-color:#000000;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#000000;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#080808;border:1px solid #262626;padding:32px;">
            <tr>
              <td style="border-bottom:1px solid #222222;padding-bottom:24px;text-align:center;">
                <div style="font-size:26px;letter-spacing:0.24em;font-weight:600;color:#ffffff;">CRESCENT</div>
                <div style="margin-top:8px;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#a3a3a3;">
                  Payment Confirmed &middot; Order ${escapeHtml(orderNumber)}
                </div>
              </td>
            </tr>
            <tr>
              <td style="padding:24px 0 16px 0;font-size:14px;line-height:1.6;color:#e5e5e5;">
                Hello ${escapeHtml(customerName)},<br /><br />
                Your payment for CRESCENT order <strong>${escapeHtml(orderNumber)}</strong> has been verified and your order status is now <strong>PAID</strong>.
              </td>
            </tr>
            <tr>
              <td style="padding:12px 16px;background-color:#000000;border:1px solid #222222;font-size:12px;line-height:1.7;color:#d4d4d4;">
                <div><strong style="color:#ffffff;">Order Reference:</strong> <span style="font-family:monospace;">${escapeHtml(orderNumber)}</span></div>
                <div><strong style="color:#ffffff;">Payment Provider:</strong> NardoPay (Visa / Mastercard)</div>
                <div><strong style="color:#ffffff;">Transaction Ref:</strong> <span style="font-family:monospace;">${escapeHtml(tranRef)}</span></div>
                <div><strong style="color:#ffffff;">Paid At:</strong> ${escapeHtml(formattedPaidDate)}</div>
              </td>
            </tr>
            <tr>
              <td style="padding-top:24px;">
                <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:#a3a3a3;margin-bottom:8px;">
                  Purchased Items
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  ${itemsHtml}
                  <tr>
                    <td style="padding:10px 0 4px 0;font-size:13px;color:#b5b5b5;">Subtotal</td>
                    <td style="padding:10px 0 4px 0;font-size:13px;color:#b5b5b5;text-align:right;font-family:monospace;">
                      ${escapeHtml(subtotalFormatted)}
                    </td>
                  </tr>
                  ${
                    discountVal > 0
                      ? `<tr>
                    <td style="padding:4px 0;font-size:13px;color:#d99a9d;">Discount Savings</td>
                    <td style="padding:4px 0;font-size:13px;color:#d99a9d;text-align:right;font-family:monospace;">
                      -${escapeHtml(formatAmount(discountVal, currency))}
                    </td>
                  </tr>`
                      : ''
                  }
                  <tr>
                    <td style="padding:4px 0 10px 0;font-size:13px;color:#b5b5b5;">Shipping</td>
                    <td style="padding:4px 0 10px 0;font-size:13px;color:#b5b5b5;text-align:right;font-family:monospace;">
                      ${escapeHtml(shippingDisplay)}
                    </td>
                  </tr>
                  <tr>
                    <td style="padding:12px 0 0 0;border-top:1px solid #222222;font-size:14px;font-weight:600;color:#ffffff;">
                      Total Paid
                    </td>
                    <td style="padding:12px 0 0 0;border-top:1px solid #222222;font-size:15px;font-weight:700;color:#ffffff;text-align:right;font-family:monospace;">
                      ${escapeHtml(totalFormatted)}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding-top:24px;border-top:1px solid #222222;margin-top:24px;font-size:13px;line-height:1.6;color:#cccccc;">
                <div style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:#a3a3a3;margin-bottom:6px;">
                  Shipping Destination
                </div>
                <div>${escapeHtml(customerName)}</div>
                <div>${escapeHtml(shippingLine)}</div>
                <div>${escapeHtml(order.customer_phone || '')}</div>
              </td>
            </tr>
            <tr>
              <td style="padding-top:28px;border-top:1px solid #222222;font-size:11px;line-height:1.6;color:#737373;text-align:center;">
                Questions regarding your order? Contact CRESCENT support at CRESCENTCLUB012@GMAIL.COM.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    'CRESCENT — PAYMENT CONFIRMED',
    `Order: ${orderNumber}`,
    `Customer: ${customerName}`,
    `Status: PAID`,
    `Payment Provider: NardoPay`,
    `Transaction Ref: ${tranRef}`,
    `Paid At: ${formattedPaidDate}`,
    '',
    'Purchased Items:',
    itemsText,
    '',
    `Subtotal: ${subtotalFormatted}`,
    ...(discountVal > 0 ? [`Discount Savings: -${formatAmount(discountVal, currency)}`] : []),
    `Shipping: ${shippingDisplay}`,
    `Total Paid: ${totalFormatted}`,
    '',
    'Shipping Destination:',
    customerName,
    shippingLine,
    order.customer_phone || '',
    '',
    'Questions regarding your order? Contact CRESCENTCLUB012@GMAIL.COM.',
  ].join('\n');

  return { subject, html, text };
}

export const DEFAULT_RESEND_FROM_ADDRESS = 'CRESCENT <access@crescentclub.store>';

async function sendTransactionalEmail(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
  from?: string;
  idempotencyKey?: string;
}): Promise<SendOrderEmailResult> {
  const recipient = (params.to || '').trim();
  if (!isValidEmailAddress(recipient)) {
    return { sent: false, skippedReason: 'invalid_recipient_email' };
  }

  const config = getEmailNotificationConfig();
  if (!config.configured || !config.provider) {
    return { sent: false, skippedReason: 'email_provider_not_configured' };
  }

  const subject = sanitizeHeaderValue(params.subject);

  if (config.provider === 'resend') {
    const apiKey = (process.env.RESEND_API_KEY || '').trim();
    const from =
      sanitizeHeaderValue(params.from || process.env.EMAIL_FROM || '') ||
      DEFAULT_RESEND_FROM_ADDRESS;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    };
    if (params.idempotencyKey) {
      headers['Idempotency-Key'] = params.idempotencyKey.slice(0, 200);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          from,
          to: [recipient],
          subject,
          html: params.html,
          text: params.text,
        }),
        signal: controller.signal,
      });

      const data = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!response.ok) {
        return {
          sent: false,
          provider: 'resend',
          error: data.message || `Resend API responded with HTTP ${response.status}`,
        };
      }

      return {
        sent: true,
        provider: 'resend',
        messageId: data.id,
      };
    } catch (err) {
      return {
        sent: false,
        provider: 'resend',
        error: err instanceof Error ? err.message : 'Resend request failed',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // SMTP provider (supports Gmail App Passwords or custom SMTP servers)
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = (process.env.SMTP_PASS || '').trim();
  const smtpHost =
    (process.env.SMTP_HOST || '').trim() ||
    (smtpUser.toLowerCase().endsWith('@gmail.com') ? 'smtp.gmail.com' : '');
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpSecure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === 'true'
    : smtpPort === 465;
  const from =
    sanitizeHeaderValue(process.env.EMAIL_FROM || '') ||
    (smtpUser ? `CRESCENT <${smtpUser}>` : 'CRESCENT <CRESCENTCLUB012@GMAIL.COM>');

  try {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: Number.isFinite(smtpPort) ? smtpPort : 465,
      secure: smtpSecure,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });

    const info = await transporter.sendMail({
      from,
      to: recipient,
      subject,
      text: params.text,
      html: params.html,
    });

    return {
      sent: true,
      provider: 'smtp',
      messageId: info.messageId,
    };
  } catch (err) {
    return {
      sent: false,
      provider: 'smtp',
      error: err instanceof Error ? err.message : 'SMTP delivery failed',
    };
  }
}

export async function sendOrderPaidConfirmationEmail(order: Order): Promise<SendOrderEmailResult> {
  const { subject, html, text } = buildOrderPaidEmailContent(order);
  return sendTransactionalEmail({
    to: order.customer_email || '',
    subject,
    html,
    text,
  });
}

function validateSafeHttpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // fallback below
  }
  return 'https://crescentclub.ai.studio/';
}

export async function sendEarlyAccessPasswordEmail(params: {
  to: string;
  password: string;
  storefrontUrl: string;
  launchFormatted?: string;
  idempotencyKey?: string;
}): Promise<SendOrderEmailResult> {
  const cleanPassword = params.password.trim();
  if (!cleanPassword) {
    return { sent: false, skippedReason: 'missing_early_access_password' };
  }

  const safeUrl = validateSafeHttpUrl(params.storefrontUrl);
  const safeLaunch = params.launchFormatted || 'Upcoming Drop';
  const subject = 'CRESCENT — Your Early Access Password';
  const from =
    sanitizeHeaderValue(process.env.EMAIL_FROM || '') || DEFAULT_RESEND_FROM_ADDRESS;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>CRESCENT — Early Access Password</title>
  </head>
  <body style="margin:0;padding:0;background-color:#000000;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#000000;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#050505;border:1px solid #222222;padding:40px 32px;">
            <!-- Brand Header -->
            <tr>
              <td style="border-bottom:1px solid #1f1f1f;padding-bottom:28px;text-align:center;">
                <div style="font-size:28px;letter-spacing:0.32em;font-weight:700;color:#ffffff;text-transform:uppercase;line-height:1.2;">
                  CRESCENT
                </div>
                <div style="margin-top:10px;font-size:10px;letter-spacing:0.24em;text-transform:uppercase;color:#888888;">
                  CASABLANCA &middot; PRIVATE EARLY ACCESS
                </div>
              </td>
            </tr>

            <!-- Notice -->
            <tr>
              <td style="padding:32px 0 20px 0;font-size:14px;line-height:1.7;color:#e0e0e0;text-align:center;">
                You have been granted priority access to the locked CRESCENT storefront. Use your private credentials below to unlock the collection.
              </td>
            </tr>

            <!-- High-Contrast Monospace Password Box -->
            <tr>
              <td align="center" style="padding:10px 0 24px 0;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#000000;border:2px solid #ffffff;text-align:center;">
                  <tr>
                    <td style="padding:24px 20px;">
                      <div style="font-size:10px;letter-spacing:0.22em;text-transform:uppercase;color:#888888;margin-bottom:10px;font-weight:600;">
                        EARLY ACCESS PASSWORD
                      </div>
                      <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,Courier,monospace;font-size:26px;font-weight:700;letter-spacing:0.2em;color:#ffffff;line-height:1.2;text-transform:uppercase;">
                        ${escapeHtml(cleanPassword)}
                      </div>
                      <div style="font-size:10px;letter-spacing:0.16em;text-transform:uppercase;color:#555555;margin-top:10px;">
                        STOREFRONT UNLOCK KEY
                      </div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <!-- Call To Action Button -->
            <tr>
              <td align="center" style="padding:12px 0 32px 0;">
                <a href="${escapeHtml(safeUrl)}" style="display:inline-block;padding:16px 36px;background-color:#ffffff;color:#000000;text-decoration:none;font-size:11px;font-weight:800;letter-spacing:0.24em;text-transform:uppercase;border:1px solid #ffffff;">
                  UNLOCK STOREFRONT &rarr;
                </a>
              </td>
            </tr>

            <!-- How To Use Steps -->
            <tr>
              <td style="padding:24px 20px;background-color:#0a0a0a;border:1px solid #1c1c1c;">
                <div style="font-size:10px;letter-spacing:0.2em;text-transform:uppercase;color:#888888;margin-bottom:12px;font-weight:600;">
                  HOW TO UNLOCK
                </div>
                <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,Courier,monospace;font-size:11px;line-height:1.9;color:#cccccc;">
                  01. Open the CRESCENT storefront.<br />
                  02. Enter your password in the unlock prompt.<br />
                  03. Secure your pieces before the public drop.
                </div>
              </td>
            </tr>

            <!-- Schedule Info -->
            ${
              safeLaunch && safeLaunch !== 'Upcoming Drop'
                ? `
            <tr>
              <td style="padding-top:24px;font-size:12px;line-height:1.6;color:#888888;text-align:center;">
                Official Drop: <strong style="color:#ffffff;">${escapeHtml(safeLaunch)}</strong>
              </td>
            </tr>`
                : ''
            }

            <!-- Footer -->
            <tr>
              <td style="padding-top:32px;border-top:1px solid #1c1c1c;margin-top:32px;font-size:11px;line-height:1.7;color:#666666;text-align:center;">
                CRESCENT &middot; Deconstructed Street Armor. Born in Casablanca.<br />
                For inquiries: <a href="mailto:access@crescentclub.store" style="color:#888888;text-decoration:none;">access@crescentclub.store</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    '==================================================',
    'CRESCENT — PRIVATE EARLY ACCESS',
    'CASABLANCA · DECONSTRUCTED STREET ARMOR',
    '==================================================',
    '',
    'You have been granted priority access to the locked CRESCENT storefront.',
    'Use your private credentials below to unlock the collection.',
    '',
    '--------------------------------------------------',
    `EARLY ACCESS PASSWORD: ${cleanPassword}`,
    '--------------------------------------------------',
    '',
    `UNLOCK STOREFRONT: ${safeUrl}`,
    '',
    'HOW TO UNLOCK:',
    '01. Open the CRESCENT storefront link above.',
    '02. Enter your password in the Early Access prompt.',
    '03. Secure your pieces before the public drop.',
    '',
    ...(safeLaunch && safeLaunch !== 'Upcoming Drop' ? [`Official Drop: ${safeLaunch}`, ''] : []),
    'CRESCENT · Born in Casablanca',
    'Inquiries: access@crescentclub.store',
  ].join('\n');

  return sendTransactionalEmail({
    to: params.to,
    from,
    subject,
    html,
    text,
    idempotencyKey: params.idempotencyKey,
  });
}
