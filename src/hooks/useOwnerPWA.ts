import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';

export interface OwnerWsEvent {
  type:
    | 'order:created'
    | 'order:updated'
    | 'product:updated'
    | 'product:deleted'
    | 'categories:updated'
    | string;
  order?: unknown;
  product?: unknown;
  productId?: string;
}

export type OwnerWsStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function detectIsIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const platform = (navigator as Navigator & { platform?: string }).platform || '';
  const isAppleTouch =
    platform === 'MacIntel' && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/.test(ua) || isAppleTouch;
}

export function detectIsStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches || nav.standalone === true
  );
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return online;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() => detectIsStandalone());
  const isIOS = detectIsIOS();

  useEffect(() => {
    const mq = window.matchMedia?.('(display-mode: standalone)');
    const checkStandalone = () => setIsInstalled(detectIsStandalone());
    mq?.addEventListener?.('change', checkStandalone);

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);

    return () => {
      mq?.removeEventListener?.('change', checkStandalone);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!deferredPrompt) return 'unavailable';
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
    }
    setDeferredPrompt(null);
    return outcome;
  }, [deferredPrompt]);

  return {
    isInstalled,
    isIOS,
    canPromptNativeInstall: Boolean(deferredPrompt),
    promptInstall,
  };
}

export function useOwnerWebSocket(opts: {
  token: string | null;
  enabled?: boolean;
  onEvent: (evt: OwnerWsEvent) => void;
  onReconnect?: () => void;
}): OwnerWsStatus {
  const { token, enabled = true, onEvent, onReconnect } = opts;
  const [status, setStatus] = useState<OwnerWsStatus>('disconnected');
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const onReconnectRef = useRef(onReconnect);
  onReconnectRef.current = onReconnect;

  useEffect(() => {
    if (!token || !enabled || typeof window === 'undefined') {
      setStatus('disconnected');
      return;
    }

    let closed = false;
    let ws: WebSocket | null = null;
    let pingTimer: number | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;
    let hasConnectedOnce = false;

    const clearTimers = () => {
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const connect = () => {
      if (closed) return;
      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');

      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const url = `${proto}://${window.location.host}/ws/owner`;

      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (closed || !ws) return;
        ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onmessage = (msg) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(String(msg.data)) as OwnerWsEvent & { type?: string };
          if (parsed.type === 'auth:ok') {
            setStatus('connected');
            attempt = 0;
            if (hasConnectedOnce) {
              onReconnectRef.current?.();
            }
            hasConnectedOnce = true;

            if (pingTimer !== null) window.clearInterval(pingTimer);
            pingTimer = window.setInterval(() => {
              if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'ping' }));
              }
            }, 25_000);
            return;
          }
          if (parsed.type === 'pong') return;
          if (parsed.type) {
            onEventRef.current(parsed);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          scheduleReconnect();
        }
      };

      ws.onerror = () => {
        // onclose will trigger reconnection
      };
    };

    const scheduleReconnect = () => {
      if (closed) return;
      setStatus('reconnecting');
      const delay = Math.min(20_000, 1000 * Math.pow(2, attempt));
      attempt += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    };

    connect();

    return () => {
      closed = true;
      clearTimers();
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
      }
      setStatus('disconnected');
    };
  }, [token, enabled]);

  return status;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export interface OwnerServiceWorkerStatus {
  supported: boolean;
  registered: boolean;
  active: boolean;
  state: ServiceWorkerState | 'none' | 'unsupported';
  scope: string;
}

async function waitForServiceWorkerActive(
  reg: ServiceWorkerRegistration,
  timeoutMs = 8000
): Promise<ServiceWorkerRegistration> {
  if (reg.active && reg.active.state === 'activated') {
    return reg;
  }

  const pendingWorker = reg.installing || reg.waiting || reg.active;
  if (!pendingWorker) {
    return reg;
  }

  if (pendingWorker.state === 'activated') {
    return reg;
  }

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pendingWorker.removeEventListener('statechange', onStateChange);
      if (reg.active) {
        resolve();
      } else {
        reject(new Error('Owner Service Worker did not finish activating in time.'));
      }
    }, timeoutMs);

    const onStateChange = () => {
      if (pendingWorker.state === 'activated' || reg.active?.state === 'activated') {
        window.clearTimeout(timer);
        pendingWorker.removeEventListener('statechange', onStateChange);
        resolve();
      } else if (pendingWorker.state === 'redundant') {
        window.clearTimeout(timer);
        pendingWorker.removeEventListener('statechange', onStateChange);
        reject(new Error('Owner Service Worker became redundant during activation.'));
      }
    };

    pendingWorker.addEventListener('statechange', onStateChange);
  });

  return reg;
}

export async function ensureOwnerServiceWorkerRegistered(): Promise<ServiceWorkerRegistration> {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Service workers are not supported in this browser.');
  }
  const existing =
    (await navigator.serviceWorker.getRegistration('/owner')) ||
    (await navigator.serviceWorker.getRegistration());
  if (existing && existing.active) {
    void existing.update().catch(() => {});
    return existing;
  }
  const reg =
    existing || (await navigator.serviceWorker.register('/owner-sw.js', { scope: '/owner' }));
  return waitForServiceWorkerActive(reg);
}

export async function getOwnerServiceWorkerStatus(): Promise<OwnerServiceWorkerStatus> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return {
      supported: false,
      registered: false,
      active: false,
      state: 'unsupported',
      scope: '',
    };
  }
  const reg =
    (await navigator.serviceWorker.getRegistration('/owner')) ||
    (await navigator.serviceWorker.getRegistration());
  if (!reg) {
    return {
      supported: true,
      registered: false,
      active: false,
      state: 'none',
      scope: '',
    };
  }
  const worker = reg.active || reg.waiting || reg.installing;
  return {
    supported: true,
    registered: true,
    active: Boolean(reg.active && reg.active.state === 'activated'),
    state: worker?.state || 'none',
    scope: reg.scope || '/owner',
  };
}

export async function getBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  const reg =
    (await navigator.serviceWorker.getRegistration('/owner')) ||
    (await navigator.serviceWorker.getRegistration());
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

function subscriptionMatchesVapidKey(
  subscription: PushSubscription,
  serverPublicKey: string
): boolean {
  try {
    const existingKeyBuffer = subscription.options?.applicationServerKey;
    if (!existingKeyBuffer) return true;
    const expected = urlBase64ToUint8Array(serverPublicKey);
    const existing = new Uint8Array(existingKeyBuffer);
    if (expected.length !== existing.length) return false;
    for (let i = 0; i < expected.length; i += 1) {
      if (expected[i] !== existing[i]) return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Owner Device';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone (CRESCENT OWNER PWA)';
  if (/iPad/i.test(ua)) return 'iPad (CRESCENT OWNER PWA)';
  if (/Macintosh|Mac OS/i.test(ua)) return 'Mac Desktop';
  if (/Windows/i.test(ua)) return 'Windows Laptop';
  if (/Android/i.test(ua)) return 'Android Device';
  return 'Web Browser';
}

export async function syncExistingBrowserPushSubscription(
  token: string,
  deviceLabel?: string
): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  const sub = await getBrowserPushSubscription();
  if (!sub) return false;

  const { publicKey } = await apiRequest<{ publicKey: string }>(
    '/api/owner/push/public-key',
    { token }
  );
  if (!subscriptionMatchesVapidKey(sub, publicKey)) {
    return false;
  }
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    return false;
  }
  await apiRequest('/api/owner/push/subscribe', {
    method: 'POST',
    token,
    body: {
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
      deviceLabel: deviceLabel || detectDeviceLabel(),
    },
  });
  return true;
}

export async function enableOwnerPushNotifications(
  token: string,
  deviceLabel?: string
): Promise<{ subscription: PushSubscription }> {
  if (!isPushSupported()) {
    throw new Error('Push notifications are not supported on this browser.');
  }
  if (!window.isSecureContext) {
    throw new Error('Web Push requires HTTPS (or localhost).');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notification permission was denied in browser settings.'
        : 'Notification permission prompt was dismissed.'
    );
  }

  const reg = await ensureOwnerServiceWorkerRegistered();

  const { publicKey } = await apiRequest<{ publicKey: string }>(
    '/api/owner/push/public-key',
    { token }
  );

  let subscription = await reg.pushManager.getSubscription();
  if (subscription && !subscriptionMatchesVapidKey(subscription, publicKey)) {
    await subscription.unsubscribe().catch(() => {});
    subscription = null;
  }

  if (!subscription) {
    const applicationServerKey = urlBase64ToUint8Array(publicKey);
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey.buffer as ArrayBuffer,
    });
  }

  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error('Browser returned an incomplete push subscription.');
  }

  await apiRequest('/api/owner/push/subscribe', {
    method: 'POST',
    token,
    body: {
      endpoint: json.endpoint,
      keys: {
        p256dh: json.keys.p256dh,
        auth: json.keys.auth,
      },
      deviceLabel: deviceLabel || detectDeviceLabel(),
    },
  });

  return { subscription };
}

export async function disableOwnerPushNotifications(token: string): Promise<void> {
  const sub = await getBrowserPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try {
    await apiRequest('/api/owner/push/unsubscribe', {
      method: 'POST',
      token,
      body: { endpoint },
    });
  } finally {
    await sub.unsubscribe().catch(() => {});
  }
}
