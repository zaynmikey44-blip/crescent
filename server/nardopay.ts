import crypto from 'node:crypto';

export const NARDOPAY_CREATE_PAYMENT_LINK_URL =
  'https://mczqwqsvumfsneoknlep.supabase.co/functions/v1/create-payment-link-api';

export interface NardoPayConfig {
  apiKey: string;
  webhookSigningSecret: string;
  apiConfigured: boolean;
  webhookConfigured: boolean;
}

export function getNardoPayConfig(): NardoPayConfig {
  const apiKey = (process.env.NARDOPAY_API_KEY || '').trim();
  const webhookSigningSecret = (process.env.NARDOPAY_WEBHOOK_SIGNING_SECRET || '').trim();
  return {
    apiKey,
    webhookSigningSecret,
    apiConfigured: apiKey.length > 0,
    webhookConfigured: webhookSigningSecret.length > 0,
  };
}

export function verifyNardoPayWebhookSignature(
  rawBody: unknown,
  signature: string | undefined,
  secret: string
): boolean {
  if (!Buffer.isBuffer(rawBody) || !secret) return false;
  if (typeof signature !== 'string') return false;
  const normalizedSig = signature.trim();
  if (!/^[a-f0-9]{64}$/i.test(normalizedSig)) return false;

  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(normalizedSig, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

export interface CreateNardoPayLinkInput {
  orderId: string;
  orderNumber: string;
  amount: number;
  currency: string;
  description: string;
  redirectUrl: string;
  webhookUrl: string;
  imageUrl?: string;
  thankYouMessage?: string;
}

export interface CreateNardoPayLinkResult {
  linkId: string;
  linkCode: string;
  checkoutUrl: string;
}

export async function createNardoPayPaymentLink(
  input: CreateNardoPayLinkInput
): Promise<CreateNardoPayLinkResult> {
  const { apiKey, apiConfigured } = getNardoPayConfig();
  if (!apiConfigured) {
    throw new Error('NardoPay card checkout is not configured yet (missing NARDOPAY_API_KEY).');
  }

  let safeImageUrl: string | undefined;
  if (input.imageUrl) {
    try {
      const parsedImg = new URL(input.imageUrl);
      if (parsedImg.protocol === 'https:') {
        safeImageUrl = parsedImg.toString();
      }
    } catch {
      safeImageUrl = undefined;
    }
  }

  const response = await fetch(NARDOPAY_CREATE_PAYMENT_LINK_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      link_type: 'payment',
      product_name: `CRESCENT Order ${input.orderNumber}`,
      amount_mode: 'fixed',
      amount: input.amount,
      currency: input.currency,
      description: input.description,
      redirect_url: input.redirectUrl,
      webhook_url: input.webhookUrl,
      ...(safeImageUrl ? { image_url: safeImageUrl } : {}),
      ...(input.thankYouMessage ? { thank_you_message: input.thankYouMessage } : {}),
      metadata: {
        order_id: input.orderId,
        order_number: input.orderNumber,
        expected_amount: input.amount,
        expected_currency: input.currency,
      },
    }),
    signal: AbortSignal.timeout(12_000),
  });

  const data = (await response.json().catch(() => ({}))) as {
    success?: boolean;
    link_id?: string;
    link_code?: string;
    url?: string;
    error?: string;
    message?: string;
  };

  if (!response.ok || data.success === false || !data.url) {
    throw new Error(
      data.error || data.message || `NardoPay payment link creation failed (${response.status}).`
    );
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(data.url);
  } catch {
    throw new Error('NardoPay returned an invalid checkout URL.');
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new Error('NardoPay returned an insecure checkout URL.');
  }

  return {
    linkId: String(data.link_id || data.link_code || ''),
    linkCode: String(data.link_code || ''),
    checkoutUrl: parsedUrl.toString(),
  };
}
