import * as webpush from 'web-push';
import {
  deletePushSubscriptionByEndpoint,
  getOrCreateVapidKeys,
  getOwnerEmail,
  listPushSubscriptions,
} from './store.ts';
import type { Order } from '../src/types/crescent.ts';

const RECENT_ORDER_PUSH_TTL_MS = 10 * 60 * 1000;
const recentlyDispatchedOrderPushes = new Map<string, number>();

function pruneDispatchedMap(now: number) {
  for (const [orderId, ts] of recentlyDispatchedOrderPushes.entries()) {
    if (now - ts > RECENT_ORDER_PUSH_TTL_MS) {
      recentlyDispatchedOrderPushes.delete(orderId);
    }
  }
  if (recentlyDispatchedOrderPushes.size > 500) {
    const oldest = recentlyDispatchedOrderPushes.keys().next().value;
    if (oldest) recentlyDispatchedOrderPushes.delete(oldest);
  }
}

function formatAmount(total: number, currency: string): string {
  const num = Number(total);
  const formatted = Number.isFinite(num)
    ? Number.isInteger(num)
      ? num.toFixed(0)
      : num.toFixed(2)
    : '0';
  return `${formatted} ${String(currency || 'MAD').toUpperCase()}`;
}

export interface PushDispatchErrorDetail {
  subscriptionId: string;
  deviceLabel: string;
  endpointHost: string;
  statusCode: number;
  message: string;
}

export interface PushDispatchResult {
  sent: number;
  failed: number;
  removed: number;
  totalSubscriptions: number;
  errors: PushDispatchErrorDetail[];
}

export async function dispatchPushPayloadToOwner(payload: {
  title: string;
  body: string;
  tag: string;
  url: string;
  orderId?: string;
  orderNumber?: string;
}): Promise<PushDispatchResult> {
  const [{ publicKey, privateKey, subject }, ownerEmail] = await Promise.all([
    getOrCreateVapidKeys(),
    getOwnerEmail(),
  ]);

  if (!publicKey || !privateKey) {
    throw new Error('VAPID public or private key could not be initialized.');
  }

  let subscriptions = await listPushSubscriptions(ownerEmail || undefined);
  if (subscriptions.length === 0) {
    // Fallback in case owner email was updated after a device subscribed
    subscriptions = await listPushSubscriptions();
  }
  if (subscriptions.length === 0) {
    return { sent: 0, failed: 0, removed: 0, totalSubscriptions: 0, errors: [] };
  }

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const encodedPayload = JSON.stringify(payload);
  let sent = 0;
  let failed = 0;
  let removed = 0;
  const errors: PushDispatchErrorDetail[] = [];

  await Promise.all(
    subscriptions.map(async (sub) => {
      let endpointHost = 'push-service';
      try {
        endpointHost = new URL(sub.endpoint).host;
      } catch {
        endpointHost = 'unknown-host';
      }

      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: {
              p256dh: sub.p256dh,
              auth: sub.auth,
            },
          },
          encodedPayload,
          { TTL: 60 * 60 * 12 }
        );
        sent += 1;
      } catch (err: unknown) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        const bodyText =
          typeof err === 'object' && err !== null && 'body' in err
            ? String((err as { body?: unknown }).body || '').trim()
            : '';
        const errMessage = err instanceof Error ? err.message : String(err || 'Unknown push error');
        const detailMsg = bodyText ? `${errMessage} (${bodyText})` : errMessage;

        if (statusCode === 404 || statusCode === 410) {
          removed += 1;
          console.warn(
            `Removing expired push subscription (${statusCode}) for ${sub.deviceLabel || endpointHost}`
          );
          await deletePushSubscriptionByEndpoint(sub.endpoint);
          errors.push({
            subscriptionId: sub.id,
            deviceLabel: sub.deviceLabel || 'Owner Device',
            endpointHost,
            statusCode,
            message: `Subscription expired on ${endpointHost} (HTTP ${statusCode}) and was removed. Re-enable push on this device.`,
          });
        } else {
          failed += 1;
          console.error(
            `Web Push send error [${endpointHost}] status=${statusCode || 'ERR'}: ${detailMsg}`
          );
          errors.push({
            subscriptionId: sub.id,
            deviceLabel: sub.deviceLabel || 'Owner Device',
            endpointHost,
            statusCode,
            message: detailMsg,
          });
        }
      }
    })
  );

  return {
    sent,
    failed,
    removed,
    totalSubscriptions: subscriptions.length,
    errors,
  };
}

export async function sendNewOrderPushNotifications(order: Order): Promise<void> {
  const now = Date.now();
  pruneDispatchedMap(now);
  if (recentlyDispatchedOrderPushes.has(order.id)) {
    return;
  }
  recentlyDispatchedOrderPushes.set(order.id, now);

  const rawSource = String(order.order_source || '').trim().toLowerCase();
  const channelLabel =
    rawSource === 'whatsapp'
      ? 'WhatsApp'
      : rawSource === 'website'
        ? 'Website'
        : rawSource
          ? rawSource.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
          : order.payment_method === 'whatsapp'
            ? 'WhatsApp'
            : 'Website';
  try {
    await dispatchPushPayloadToOwner({
      title: 'New CRESCENT Order',
      body: `${order.order_number} · ${order.customer_name} · ${formatAmount(order.total, order.currency)} · ${channelLabel}`,
      tag: `order-${order.id}`,
      url: `/owner?orderId=${encodeURIComponent(order.id)}`,
      orderId: order.id,
      orderNumber: order.order_number,
    });
  } catch (err) {
    console.error('Failed dispatching new order push notification:', err);
  }
}

export async function sendTestPushNotification(): Promise<PushDispatchResult> {
  return dispatchPushPayloadToOwner({
    title: 'CRESCENT OWNER',
    body: 'Instant order notifications are active on this device.',
    tag: `crescent-test-${Date.now()}`,
    url: '/owner',
  });
}
