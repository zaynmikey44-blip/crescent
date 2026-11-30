import 'dotenv/config';
import compression from 'compression';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import {
  getEmailNotificationConfig,
  sendEarlyAccessPasswordEmail,
  sendOrderPaidConfirmationEmail,
} from './server/email.ts';
import {
  getOptimizedMediaVariant,
  negotiateImageFormat,
  normalizeRequestedWidth,
} from './server/imageOptimizer.ts';
import {
  createNardoPayPaymentLink,
  getNardoPayConfig,
  verifyNardoPayWebhookSignature,
} from './server/nardopay.ts';
import { sendNewOrderPushNotifications, sendTestPushNotification } from './server/push.ts';
import {
  UPLOADS_DIR,
  addProductToWishlist,
  addSubscriber,
  claimAdminCredentials,
  claimPendingEarlyAccessCustomers,
  claimSingleEarlyAccessCustomerForDelivery,
  createOrderRecord,
  createProduct,
  deleteEarlyAccessEmailCustomer,
  deleteProduct,
  deletePushSubscriptionByEndpoint,
  deletePushSubscriptionById,
  deleteSubscriber,
  getAdminAuthStatus,
  getDeliverableStorePassword,
  getOrCreateVapidKeys,
  getOrderById,
  getOrderByNardoPayLinkId,
  getOrderByOrderNumber,
  getOwnerEmail,
  getProductById,
  getPushDiagnostics,
  getStoreLockVerificationMeta,
  getStoreSettings,
  getUploadedMediaById,
  hasProcessedWebhookEvent,
  listAdminCategories,
  listAdminShippingZones,
  listEarlyAccessEmailCustomers,
  listHiddenCategorySlugs,
  listOrdersForCustomer,
  listOrdersForOwner,
  listProducts,
  listPublicShippingZones,
  listPushSubscriptions,
  listSubscribers,
  listWishlistProductIds,
  listWishlistProducts,
  markEarlyAccessCustomerFailed,
  markEarlyAccessCustomerSent,
  markOrderFailedFromVerifiedWebhook,
  markOrderPaidFromVerifiedWebhook,
  normalizeCategoryIdentity,
  recordWebhookEvent,
  registerEarlyAccessEmailCustomer,
  removeProductFromWishlist,
  resolveEnabledShippingZoneForCountry,
  saveProductImage,
  setCategoryVisibility,
  timingSafeEqualStrings,
  updateAdminCredentials,
  updateOrderPaymentAndStatus,
  updateProduct,
  updateSchedulerStatus,
  updateShippingZone,
  updateStoreSettings,
  upsertPushSubscription,
  verifyAdminCredentials,
  verifyAdminPasscodeOnly,
  verifyStoreAccessPassword,
} from './server/store.ts';
import { getOrCreateUser, updateUserProfileByUid } from './src/db/users.ts';
import {
  attachOptionalAuth,
  requireAuth,
  requireOwner,
  signOwnerSessionToken,
  verifyOwnerSessionFromToken,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  DEFAULT_LAUNCH_TIMEZONE,
  DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES,
  formatCasablancaDateTime,
  getScheduledDeliveryEpochMs,
  getTargetEpochMs,
  resolveValidTimeZone,
} from './src/lib/countdown.ts';
import {
  CANONICAL_BASE_URL,
  COLLECTION_SEO_CATALOG,
  extractProductSlugFromLocation,
  inferImageMimeType,
  resolveRouteSeo,
  slugifyCollection,
} from './src/lib/seo.ts';
import { isStoreGateActive } from './src/lib/storeLock.ts';
import type {
  EarlyAccessCustomer,
  EarlyAccessDeliverySummary,
  OrderItem,
  StoreSettings,
} from './src/types/crescent.ts';

const PORT = Number(process.env.PORT || 3000);

const CHECKOUT_SIGNING_SECRET =
  process.env.CHECKOUT_SIGNING_SECRET || crypto.randomBytes(32).toString('hex');

const STORE_LOCK_SIGNING_SECRET =
  process.env.CHECKOUT_SIGNING_SECRET ||
  process.env.ADMIN_SESSION_SECRET ||
  CHECKOUT_SIGNING_SECRET;

const STORE_UNLOCK_COOKIE_NAME = 'crescent_early_access';
const STORE_UNLOCK_MAX_AGE_SEC = 12 * 60 * 60;

function signRetryToken(orderId: string): string {
  return crypto.createHmac('sha256', CHECKOUT_SIGNING_SECRET).update(`retry:${orderId}`).digest('hex');
}

function parseCookieHeader(rawCookie?: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!rawCookie) return result;
  for (const part of rawCookie.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function buildStoreUnlockCookieHeader(value: string, req: Request, maxAgeSec: number): string {
  const forwardedProto = String(req.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const isHttps = req.secure || forwardedProto === 'https';
  if (isHttps) {
    return `${STORE_UNLOCK_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; Secure; SameSite=None; Partitioned`;
  }
  return `${STORE_UNLOCK_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; SameSite=Lax`;
}

function signStoreUnlockCookieValue(passwordHashFingerprint: string, epoch: number): string {
  const payload = {
    v: 1,
    fp: passwordHashFingerprint,
    ep: epoch,
    exp: Date.now() + STORE_UNLOCK_MAX_AGE_SEC * 1000,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', STORE_LOCK_SIGNING_SECRET)
    .update(`early_access:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyStoreUnlockCookieValue(
  token: string,
  passwordHashFingerprint: string,
  epoch: number
): boolean {
  if (!token || token.length > 1024 || passwordHashFingerprint === 'none') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', STORE_LOCK_SIGNING_SECRET)
    .update(`early_access:${encoded}`)
    .digest('base64url');

  if (!timingSafeEqualStrings(sig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      v?: number;
      fp?: string;
      ep?: number;
      exp?: number;
    };
    if (parsed.v !== 1) return false;
    if (typeof parsed.exp !== 'number' || parsed.exp <= Date.now()) return false;
    if (typeof parsed.ep !== 'number' || parsed.ep !== epoch) return false;
    if (typeof parsed.fp !== 'string' || !timingSafeEqualStrings(parsed.fp, passwordHashFingerprint)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getAppOrigin(req: Request): string {
  const rawHost = String(req.get('x-forwarded-host') || req.get('host') || '')
    .split(',')[0]
    .trim();
  const isValidHost = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost);
  const hostNameOnly = rawHost.split(':')[0].toLowerCase();
  const isLocalHost =
    !rawHost ||
    hostNameOnly === 'localhost' ||
    hostNameOnly === '127.0.0.1' ||
    hostNameOnly === '0.0.0.0';

  if (isValidHost && !isLocalHost) {
    const rawProto = String(req.get('x-forwarded-proto') || req.protocol || 'https')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const proto = rawProto === 'https' || hostNameOnly.endsWith('.run.app') ? 'https' : 'http';
    return `${proto}://${rawHost}`;
  }

  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL') {
    try {
      const parsed = new URL(process.env.APP_URL);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fall through to local host fallback
    }
  }

  const fallbackHost = isValidHost ? rawHost : `localhost:${PORT}`;
  const rawProto = String(req.get('x-forwarded-proto') || req.protocol || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';
  return `${proto}://${fallbackHost}`;
}

function isValidImageUrl(url: string): boolean {
  if (!url) return true;
  if (url.includes('..') || url.startsWith('//')) return false;
  if (
    url === '/og-crescent.png' ||
    url.startsWith('/api/media/') ||
    url.startsWith('/uploads/') ||
    url.startsWith('/assets/')
  ) {
    return true;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidExternalHttpUrl(url: string): boolean {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidIdParam(value: string): boolean {
  return /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}

function getClientIp(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || 'unknown';
  return String(raw).slice(0, 64);
}

function createRateLimiter(opts: {
  windowMs: number;
  max: number;
  keyPrefix: string;
  message: string;
}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const MAX_BUCKETS = 10_000;

  return (req: Request, res: Response, next: () => void) => {
    const now = Date.now();
    if (buckets.size >= MAX_BUCKETS) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
      if (buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey) buckets.delete(oldestKey);
      }
    }

    const key = `${opts.keyPrefix}:${getClientIp(req)}`;
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
      next();
      return;
    }

    if (existing.count >= opts.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: opts.message });
      return;
    }

    existing.count += 1;
    next();
  };
}

async function bootstrap() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(compression({ threshold: 1024 }));

  app.get('/health', (_req, res) => {
    res.status(200).json({ ok: true });
  });

  const ownerWsClients = new Set<WebSocket>();
  function broadcastOwnerEvent(type: string, payload: Record<string, unknown> = {}) {
    if (ownerWsClients.size === 0) return;
    const message = JSON.stringify({
      type,
      ...payload,
      ts: new Date().toISOString(),
    });
    for (const client of ownerWsClients) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(message);
        } catch {
          // ignore broken socket write
        }
      }
    }
  }

  // Defensive security headers across all responses (compatible with iframe preview & OAuth popups)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self)');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Tight payload bounds: raw buffer for NardoPay webhook HMAC verification, 128KB JSON for standard APIs, 12MB for owner uploads
  const parseNormalizedJsonBody = (req: Request, next: (err?: unknown) => void) => {
    if (typeof req.body !== 'string') {
      if (req.body === undefined) {
        req.body = {};
      }
      next();
      return;
    }

    let raw = req.body;
    if (raw.charCodeAt(0) === 0xfeff) {
      raw = raw.slice(1);
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      req.body = {};
      next();
      return;
    }

    try {
      let parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        const inner = parsed.trim();
        if (
          (inner.startsWith('{') && inner.endsWith('}')) ||
          (inner.startsWith('[') && inner.endsWith(']'))
        ) {
          try {
            parsed = JSON.parse(inner);
          } catch {
            // Keep original parsed string; route schema will validate
          }
        }
      }
      req.body = parsed === null ? {} : parsed;
      next();
    } catch (parseErr) {
      const syntaxErr =
        parseErr instanceof SyntaxError
          ? (parseErr as SyntaxError & { status?: number; statusCode?: number; type?: string })
          : Object.assign(new SyntaxError('Invalid JSON request body.'), {
              status: 400,
              statusCode: 400,
              type: 'entity.parse.failed',
            });
      syntaxErr.status = 400;
      syntaxErr.statusCode = 400;
      syntaxErr.type = 'entity.parse.failed';
      next(syntaxErr);
    }
  };

  const jsonStandard = express.text({
    type: ['application/json', 'application/*+json'],
    limit: '128kb',
  });
  const jsonUpload = express.text({
    type: ['application/json', 'application/*+json'],
    limit: '12mb',
  });
  const urlEncodedStandard = express.urlencoded({ extended: false, limit: '32kb' });

  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
      next();
      return;
    }
    if (!req.path.startsWith('/api/') || req.path === '/api/payments/nardopay/webhook') {
      next();
      return;
    }
    if (req.path === '/api/admin/upload') {
      jsonUpload(req, res, (err) => {
        if (err) {
          next(err);
          return;
        }
        parseNormalizedJsonBody(req, next);
      });
      return;
    }
    jsonStandard(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      parseNormalizedJsonBody(req, (jsonErr) => {
        if (jsonErr) {
          next(jsonErr);
          return;
        }
        urlEncodedStandard(req, res, next);
      });
    });
  });

  const globalApiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    keyPrefix: 'api',
    message: 'Too many requests. Please slow down and try again shortly.',
  });
  const authRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyPrefix: 'admin-auth',
    message: 'Too many sign-in attempts. Wait 15 minutes and try again.',
  });
  const unlockRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    keyPrefix: 'unlock',
    message: 'Too many password attempts. Wait a few minutes and try again.',
  });
  const subscribeRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 8,
    keyPrefix: 'subscribe',
    message: 'Too many registration attempts. Please try again later.',
  });
  const checkoutRateLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 12,
    keyPrefix: 'checkout',
    message: 'Too many checkout attempts. Please wait a few minutes and try again.',
  });
  const orderStatusRateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 30,
    keyPrefix: 'order-status',
    message: 'Too many order verification requests. Please wait a moment.',
  });

  // Prevent stale cross-device API responses + apply global API rate limit
  app.use('/api', (req, res, next) => {
    if (!req.path.startsWith('/media/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      globalApiLimiter(req, res, next);
      return;
    }
    next();
  });

  // Serve synced product images stored in Cloud SQL with AVIF/WebP negotiation & responsive width support
  app.get('/api/media/:id', async (req, res) => {
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(id)) {
      res.status(400).send('Invalid media identifier');
      return;
    }
    try {
      const media = await getUploadedMediaById(id);
      if (!media) {
        res.status(404).send('Media not found');
        return;
      }
      const requestedWidth = normalizeRequestedWidth(req.query.w);
      const targetFormat = negotiateImageFormat(req.headers.accept, req.query.fmt, media.mimeType);
      const variant = await getOptimizedMediaVariant({
        id,
        sourceBuffer: media.buffer,
        sourceMime: media.mimeType,
        targetFormat,
        width: requestedWidth,
      });
      res.setHeader('Content-Type', variant.mimeType);
      res.setHeader('Vary', 'Accept');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(variant.buffer);
    } catch (err) {
      console.error('Media fetch error:', err);
      res.status(500).send('Unable to load media.');
    }
  });

  // Legacy local disk uploads fallback with path-confinement validation
  app.get('/uploads/:filename', (req, res) => {
    const filename = req.params.filename;
    if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(filename)) {
      res.status(400).send('Invalid filename');
      return;
    }
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).send('Not found');
      return;
    }
    res.sendFile(resolved);
  });

  function resolveStaticAssetPath(filename: string): string | null {
    const publicPath = path.resolve(process.cwd(), 'public', filename);
    const distPath = path.resolve(process.cwd(), 'dist', filename);
    if (fs.existsSync(publicPath)) return publicPath;
    if (fs.existsSync(distPath)) return distPath;
    return null;
  }

  // Serve official 1200x630 CRESCENT Open Graph sharing image publicly
  app.get('/og-crescent.png', (_req, res) => {
    const filePath = resolveStaticAssetPath('og-crescent.png');
    if (!filePath) {
      res.status(404).send('Sharing preview image not found');
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(filePath);
  });

  // Serve CRESCENT OWNER PWA manifest, service worker (with Service-Worker-Allowed: /owner), and PNG icons
  app.get('/owner-manifest.webmanifest', (_req, res) => {
    const filePath = resolveStaticAssetPath('owner-manifest.webmanifest');
    if (!filePath) {
      res.status(404).send('Owner PWA manifest not found');
      return;
    }
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(filePath);
  });

  app.get('/owner-sw.js', (_req, res) => {
    const filePath = resolveStaticAssetPath('owner-sw.js');
    if (!filePath) {
      res.status(404).send('Owner service worker not found');
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', '/owner');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(filePath);
  });

  for (const iconName of [
    'owner-icon-192.png',
    'owner-icon-512.png',
    'owner-icon-maskable-512.png',
    'owner-apple-touch-icon.png',
  ]) {
    app.get(`/${iconName}`, (_req, res) => {
      const filePath = resolveStaticAssetPath(iconName);
      if (!filePath) {
        res.status(404).send('Icon not found');
        return;
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.sendFile(filePath);
    });
  }

  function extractWhatsAppDigits(raw: string): string {
    let cleaned = raw.trim().replace(/[\s\-().]/g, '');
    if (cleaned.startsWith('00')) {
      cleaned = cleaned.slice(2);
    }
    return cleaned.replace(/\D/g, '');
  }

  function resolveEffectiveWhatsAppNumber(settingsWhatsapp: string): string {
    return (settingsWhatsapp || process.env.WHATSAPP_ORDER_NUMBER || '').trim();
  }

  const PUBLIC_CACHE_TTL_MS = 15_000;
  type PublicConfigPayload = {
    settings: Awaited<ReturnType<typeof getStoreSettings>>;
    shippingZones: Awaited<ReturnType<typeof listPublicShippingZones>>;
    hiddenCategories: string[];
    paymentGateway: string;
    paymentMethods: {
      nardopayConfigured: boolean;
      webhookConfigured: boolean;
      whatsappOrderingConfigured: boolean;
      emailConfigured: boolean;
      emailProvider: string | null;
    };
  };
  let storeLockEpoch = 1;
  let cachedPublicConfig: { expiresAt: number; payload: PublicConfigPayload } | null = null;
  let cachedStoreLockMeta: {
    expiresAt: number;
    meta: Awaited<ReturnType<typeof getStoreLockVerificationMeta>>;
  } | null = null;
  let cachedPublicProducts: {
    expiresAt: number;
    items: Awaited<ReturnType<typeof listProducts>>;
  } | null = null;

  function invalidatePublicCache() {
    cachedPublicConfig = null;
    cachedStoreLockMeta = null;
    cachedPublicProducts = null;
  }

  async function getCachedStoreLockMeta() {
    if (cachedStoreLockMeta && cachedStoreLockMeta.expiresAt > Date.now()) {
      return cachedStoreLockMeta.meta;
    }
    const meta = await getStoreLockVerificationMeta();
    cachedStoreLockMeta = { expiresAt: Date.now() + PUBLIC_CACHE_TTL_MS, meta };
    return meta;
  }

  async function getPublicLockContext(req: Request): Promise<{
    settings: Awaited<ReturnType<typeof getStoreSettings>>;
    passwordHashFingerprint: string;
    storeLocked: boolean;
    storeUnlocked: boolean;
    isVisitorLocked: boolean;
  }> {
    const meta = await getCachedStoreLockMeta();
    const storeLocked = isStoreGateActive(meta.settings);
    if (!storeLocked) {
      return {
        settings: meta.settings,
        passwordHashFingerprint: meta.passwordHashFingerprint,
        storeLocked: false,
        storeUnlocked: true,
        isVisitorLocked: false,
      };
    }
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieToken = cookies[STORE_UNLOCK_COOKIE_NAME] || '';
    const storeUnlocked = verifyStoreUnlockCookieValue(
      cookieToken,
      meta.passwordHashFingerprint,
      storeLockEpoch
    );
    return {
      settings: meta.settings,
      passwordHashFingerprint: meta.passwordHashFingerprint,
      storeLocked: true,
      storeUnlocked,
      isVisitorLocked: !storeUnlocked,
    };
  }

  async function getCachedPublicConfig(): Promise<PublicConfigPayload> {
    if (cachedPublicConfig && cachedPublicConfig.expiresAt > Date.now()) {
      return cachedPublicConfig.payload;
    }
    const [settings, enabledZones, hiddenCategories] = await Promise.all([
      getStoreSettings(),
      listPublicShippingZones(),
      listHiddenCategorySlugs(),
    ]);
    const nardo = getNardoPayConfig();
    const emailCfg = getEmailNotificationConfig();
    const effectiveWhatsapp = resolveEffectiveWhatsAppNumber(settings.whatsapp_number);
    const whatsappDigits = extractWhatsAppDigits(effectiveWhatsapp);
    const whatsappOrderingConfigured = Boolean(
      settings.whatsapp_ordering_enabled &&
        whatsappDigits.length >= 7 &&
        whatsappDigits.length <= 15
    );
    const {
      last_scheduler_run_at: _omitRunAt,
      last_scheduler_error: _omitErr,
      ...publicSettings
    } = settings;
    const payload: PublicConfigPayload = {
      settings: {
        ...publicSettings,
        whatsapp_number: effectiveWhatsapp,
      },
      shippingZones: enabledZones,
      hiddenCategories,
      paymentGateway: nardo.apiConfigured ? 'nardopay_live' : 'nardopay_setup_required',
      paymentMethods: {
        nardopayConfigured: nardo.apiConfigured,
        webhookConfigured: nardo.webhookConfigured,
        whatsappOrderingConfigured,
        emailConfigured: emailCfg.configured,
        emailProvider: emailCfg.provider,
      },
    };
    cachedPublicConfig = { expiresAt: Date.now() + PUBLIC_CACHE_TTL_MS, payload };
    return payload;
  }

  function buildEarlyAccessScheduleSummary(
    settings: StoreSettings,
    customers: EarlyAccessCustomer[],
    nowMs = Date.now(),
    deliverablePassword?: string | null
  ): EarlyAccessDeliverySummary {
    const timeZone = resolveValidTimeZone(settings.launch_timezone || DEFAULT_LAUNCH_TIMEZONE);
    const launchIso = (settings.launch_date_iso || '').trim();
    const offsetMinutes = Number.isFinite(Number(settings.password_delivery_offset_minutes))
      ? Math.max(0, Number(settings.password_delivery_offset_minutes))
      : DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES;
    const launchEpochMs = getTargetEpochMs(launchIso, timeZone);
    const scheduledDeliveryEpochMs = getScheduledDeliveryEpochMs(launchIso, timeZone, offsetMinutes);
    const autoEnabled = settings.auto_password_delivery_enabled !== false;
    const windowActive = Boolean(
      settings.early_access_enabled &&
        autoEnabled &&
        launchEpochMs > 0 &&
        scheduledDeliveryEpochMs > 0 &&
        nowMs >= scheduledDeliveryEpochMs
    );
    const emailCfg = getEmailNotificationConfig();

    const counts = {
      total: customers.length,
      eligible: customers.filter((c) => c.eligible).length,
      pending: customers.filter((c) => c.delivery_status === 'pending').length,
      sending: customers.filter((c) => c.delivery_status === 'sending').length,
      sent: customers.filter((c) => c.delivery_status === 'sent').length,
      failed: customers.filter((c) => c.delivery_status === 'failed').length,
    };

    return {
      timezone: timeZone,
      early_access_enabled: Boolean(settings.early_access_enabled),
      auto_delivery_enabled: autoEnabled,
      launch_date_iso: launchIso,
      launch_epoch_ms: launchEpochMs,
      launch_formatted: formatCasablancaDateTime(launchEpochMs, timeZone),
      delivery_offset_minutes: offsetMinutes,
      scheduled_delivery_epoch_ms: scheduledDeliveryEpochMs,
      scheduled_delivery_formatted: formatCasablancaDateTime(scheduledDeliveryEpochMs, timeZone),
      window_active: windowActive,
      has_store_password: Boolean(settings.has_store_password),
      has_deliverable_password: Boolean(settings.has_deliverable_password),
      deliverable_password: deliverablePassword || undefined,
      email_configured: emailCfg.configured,
      email_provider: emailCfg.provider,
      last_scheduler_run_at: settings.last_scheduler_run_at || '',
      last_scheduler_error: settings.last_scheduler_error || '',
      counts,
    };
  }

  function getScheduledEmailStorefrontUrl(): string {
    const appUrl = (process.env.APP_URL || '').trim();
    if (appUrl && appUrl !== 'MY_APP_URL') {
      try {
        const parsed = new URL(appUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          return `${parsed.origin}/`;
        }
      } catch {
        // fallback below
      }
    }
    return `${getSeoCanonicalBaseOrigin()}/`;
  }

  async function dispatchEmailToClaimedCustomer(
    customer: EarlyAccessCustomer,
    settings: StoreSettings,
    password: string
  ): Promise<{ sent: boolean; customer: EarlyAccessCustomer | null; error?: string }> {
    const timeZone = resolveValidTimeZone(settings.launch_timezone || DEFAULT_LAUNCH_TIMEZONE);
    const launchFormatted = formatCasablancaDateTime(settings.launch_date_iso, timeZone);
    const storefrontUrl = getScheduledEmailStorefrontUrl();
    const res = await sendEarlyAccessPasswordEmail({
      to: customer.email,
      password,
      storefrontUrl,
      launchFormatted,
      idempotencyKey: `crescent-early-access-${customer.id}`,
    });

    if (res.sent) {
      const updated = await markEarlyAccessCustomerSent(customer.id, {
        launchIso: settings.launch_date_iso || '',
        provider: res.provider || 'resend',
        messageId: res.messageId || '',
      });
      return { sent: true, customer: updated };
    }

    const errMessage =
      res.error ||
      (res.skippedReason === 'email_provider_not_configured'
        ? 'Resend API key is not configured.'
        : res.skippedReason || 'Email delivery failed.');
    const updated = await markEarlyAccessCustomerFailed(customer.id, errMessage);
    return { sent: false, customer: updated, error: errMessage };
  }

  let schedulerInFlight: Promise<{
    ran: boolean;
    sent: number;
    failed: number;
    skippedReason?: string;
  }> | null = null;

  async function runEarlyAccessPasswordScheduler(options?: {
    trigger?: string;
    force?: boolean;
  }): Promise<{ ran: boolean; sent: number; failed: number; skippedReason?: string }> {
    if (schedulerInFlight) {
      return schedulerInFlight;
    }

    schedulerInFlight = (async () => {
      const runAt = new Date().toISOString();
      try {
        const settings = await getStoreSettings();
        if (!settings.early_access_enabled && !options?.force) {
          return { ran: true, sent: 0, failed: 0, skippedReason: 'early_access_inactive' };
        }
        if (settings.auto_password_delivery_enabled === false && !options?.force) {
          return { ran: true, sent: 0, failed: 0, skippedReason: 'auto_delivery_disabled' };
        }

        const timeZone = resolveValidTimeZone(settings.launch_timezone || DEFAULT_LAUNCH_TIMEZONE);
        const offsetMinutes = Number.isFinite(Number(settings.password_delivery_offset_minutes))
          ? Math.max(0, Number(settings.password_delivery_offset_minutes))
          : DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES;
        const launchEpochMs = getTargetEpochMs(settings.launch_date_iso || '', timeZone);
        const deliveryEpochMs = getScheduledDeliveryEpochMs(
          settings.launch_date_iso || '',
          timeZone,
          offsetMinutes
        );

        if (!options?.force && (launchEpochMs <= 0 || deliveryEpochMs <= 0)) {
          return { ran: true, sent: 0, failed: 0, skippedReason: 'launch_date_not_configured' };
        }

        // Strict guard: NEVER send passwords before the scheduled time unless forced by the owner
        if (!options?.force && Date.now() < deliveryEpochMs) {
          return { ran: true, sent: 0, failed: 0, skippedReason: 'before_scheduled_time' };
        }

        const emailCfg = getEmailNotificationConfig();
        if (!emailCfg.configured) {
          await updateSchedulerStatus(
            runAt,
            'Resend API key (RESEND_API_KEY) is not configured yet. Pending customers remain queued.'
          );
          return { ran: true, sent: 0, failed: 0, skippedReason: 'email_provider_not_configured' };
        }

        const deliverablePassword = await getDeliverableStorePassword();
        if (!deliverablePassword) {
          await updateSchedulerStatus(
            runAt,
            'Early Access password must be saved in Store Settings so scheduled emails can include it.'
          );
          return { ran: true, sent: 0, failed: 0, skippedReason: 'missing_deliverable_password' };
        }

        let totalSent = 0;
        let totalFailed = 0;
        let lastError = '';

        // Process batches cleanly with duplicate-safe atomic claims
        for (let batch = 0; batch < 10; batch++) {
          const claimed = await claimPendingEarlyAccessCustomers(25);
          if (claimed.length === 0) break;

          for (let i = 0; i < claimed.length; i++) {
            const cust = claimed[i];
            const result = await dispatchEmailToClaimedCustomer(cust, settings, deliverablePassword);
            if (result.sent) {
              totalSent += 1;
            } else {
              totalFailed += 1;
              lastError = result.error || lastError;
            }
            if (i < claimed.length - 1) {
              await new Promise((r) => setTimeout(r, 150));
            }
          }

          if (claimed.length < 25) break;
        }

        await updateSchedulerStatus(runAt, lastError);
        if (totalSent > 0 || totalFailed > 0 || options?.trigger === 'manual') {
          broadcastOwnerEvent('early-access:updated', {
            sent: totalSent,
            failed: totalFailed,
          });
        }
        return { ran: true, sent: totalSent, failed: totalFailed };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Scheduler run failed.';
        console.error('Early Access scheduler error:', err);
        await updateSchedulerStatus(runAt, msg);
        return { ran: false, sent: 0, failed: 0, skippedReason: msg };
      } finally {
        schedulerInFlight = null;
      }
    })();

    return schedulerInFlight;
  }

  async function getCachedPublicProducts() {
    if (cachedPublicProducts && cachedPublicProducts.expiresAt > Date.now()) {
      return cachedPublicProducts.items;
    }
    const [allPublished, hiddenSlugs] = await Promise.all([
      listProducts(false),
      listHiddenCategorySlugs(),
    ]);
    const hiddenSet = new Set(hiddenSlugs);
    const items =
      hiddenSet.size > 0
        ? allPublished.filter((p) => !hiddenSet.has(normalizeCategoryIdentity(p.category).slug))
        : allPublished;
    cachedPublicProducts = { expiresAt: Date.now() + PUBLIC_CACHE_TTL_MS, items };
    return items;
  }

  // ---------- Public Config & Store Settings ----------
  app.get('/api/public/config', async (req, res) => {
    try {
      const [payload, lockCtx] = await Promise.all([
        getCachedPublicConfig(),
        getPublicLockContext(req),
      ]);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Vary', 'Cookie');
      res.json({
        ...payload,
        settings: lockCtx.isVisitorLocked
          ? { ...payload.settings, whatsapp_number: '' }
          : payload.settings,
        shippingZones: lockCtx.isVisitorLocked ? [] : payload.shippingZones,
        hiddenCategories: lockCtx.isVisitorLocked ? [] : payload.hiddenCategories,
        storeLocked: lockCtx.storeLocked,
        storeUnlocked: lockCtx.storeUnlocked,
      });
    } catch (err) {
      console.error('Public config load error:', err);
      res.status(500).json({ error: 'Failed to load configuration.' });
    }
  });

  app.get('/api/public/shipping-zones', async (req, res) => {
    try {
      const [payload, lockCtx] = await Promise.all([
        getCachedPublicConfig(),
        getPublicLockContext(req),
      ]);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Vary', 'Cookie');
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Store is currently locked for Early Access.',
          locked: true,
        });
        return;
      }
      res.json({ zones: payload.shippingZones });
    } catch (err) {
      console.error('Public shipping zones load error:', err);
      res.status(500).json({ error: 'Failed to load enabled shipping destinations.' });
    }
  });

  app.post('/api/public/unlock-store', unlockRateLimiter, async (req, res) => {
    const parsed = z
      .object({ password: z.string().min(1, 'Password is required.').max(120) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter the Early Access password.' });
      return;
    }
    try {
      const meta = await getStoreLockVerificationMeta();
      if (!meta.settings.has_store_password || meta.passwordHashFingerprint === 'none') {
        res.status(403).json({
          error: 'Early Access password is not active yet. Register your phone number below for priority access.',
        });
        return;
      }
      const ok = await verifyStoreAccessPassword(parsed.data.password);
      if (!ok) {
        res.status(401).json({ error: 'Incorrect Early Access password.' });
        return;
      }
      const cookieVal = signStoreUnlockCookieValue(meta.passwordHashFingerprint, storeLockEpoch);
      res.setHeader(
        'Set-Cookie',
        buildStoreUnlockCookieHeader(cookieVal, req, STORE_UNLOCK_MAX_AGE_SEC)
      );
      res.json({ unlocked: true });
    } catch (err) {
      console.error('Unlock store error:', err);
      res.status(500).json({ error: 'Unable to verify password.' });
    }
  });

  app.post('/api/public/lock-store', (req, res) => {
    res.setHeader('Set-Cookie', buildStoreUnlockCookieHeader('', req, 0));
    res.json({ unlocked: false });
  });

  // ---------- Early Access Subscription ----------
  function countPhoneDigits(raw: string): number {
    return raw.replace(/\D/g, '').length;
  }

  function normalizeSubscriberPhone(countryCode: string, rawPhone: string): string {
    let cleaned = rawPhone.trim().replace(/[\s\-().]/g, '');
    if (cleaned.startsWith('00')) {
      cleaned = `+${cleaned.slice(2)}`;
    }
    const ccDigits = countryCode.replace(/\D/g, '');
    if (cleaned.startsWith(countryCode)) {
      cleaned = cleaned.slice(countryCode.length);
    } else if (cleaned.startsWith('+')) {
      cleaned = cleaned.slice(1);
      if (ccDigits && cleaned.startsWith(ccDigits) && cleaned.length - ccDigits.length >= 7) {
        cleaned = cleaned.slice(ccDigits.length);
      }
    } else if (ccDigits && cleaned.startsWith(ccDigits) && cleaned.length - ccDigits.length >= 7) {
      cleaned = cleaned.slice(ccDigits.length);
    }

    const digitsOnly = cleaned.replace(/\D/g, '');
    if (countryCode === '+212' && digitsOnly.startsWith('0') && digitsOnly.length === 10) {
      return digitsOnly.slice(1);
    }
    return digitsOnly;
  }

  const subscribeSchema = z.object({
    country_code: z
      .string()
      .trim()
      .regex(/^\+\d{1,4}$/, 'Invalid country code.'),
    phone_number: z.string().trim().min(1, 'Phone number is required.'),
  });

  app.post('/api/early-access/subscribe', subscribeRateLimiter, async (req, res) => {
    const parsed = subscribeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid phone number.' });
      return;
    }

    const normalizedPhone = normalizeSubscriberPhone(
      parsed.data.country_code,
      parsed.data.phone_number
    );

    if (!/^\d{7,15}$/.test(normalizedPhone)) {
      res.status(400).json({ error: 'Enter a valid phone number (7 to 15 digits).' });
      return;
    }

    if (parsed.data.country_code === '+212' && !/^[567]\d{8}$/.test(normalizedPhone)) {
      res.status(400).json({ error: 'Enter a valid 9-digit Moroccan mobile number (e.g. 612345678).' });
      return;
    }

    try {
      const settings = await getStoreSettings();
      if (!settings.early_access_enabled) {
        res.status(403).json({ error: 'Early Access registration is currently closed.' });
        return;
      }
      const result = await addSubscriber(parsed.data.country_code, normalizedPhone);
      if (!result.created) {
        res.status(409).json({
          error: 'This phone number is already registered for CRESCENT Early Access.',
          alreadySubscribed: true,
        });
        return;
      }
      res.status(201).json({
        message: 'You are registered for CRESCENT Early Access.',
        subscriber: result.subscriber,
      });
    } catch (err) {
      console.error('Subscribe error:', err);
      res.status(500).json({ error: 'Subscription failed.' });
    }
  });

  const waitlistValidateSchema = z
    .object({
      email: z.string().trim().min(5, 'Enter a valid email address.').max(180, 'Email address is too long.'),
    })
    .strict();

  function validateNormalizedCustomerEmail(raw: string): { valid: boolean; email: string; docId: string } {
    const normalizedEmail = raw.trim().toLowerCase();
    const isStrictEmail =
      normalizedEmail.length >= 5 &&
      normalizedEmail.length <= 180 &&
      /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(normalizedEmail) &&
      !normalizedEmail.includes('..') &&
      !normalizedEmail.startsWith('.') &&
      !normalizedEmail.split('@')[1]?.startsWith('.') &&
      !normalizedEmail.split('@')[1]?.startsWith('-');
    const docId = crypto.createHash('sha256').update(normalizedEmail, 'utf8').digest('hex');
    return { valid: isStrictEmail, email: normalizedEmail, docId };
  }

  app.post('/api/waitlist/validate', subscribeRateLimiter, (req, res) => {
    const parsed = waitlistValidateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
      return;
    }

    const check = validateNormalizedCustomerEmail(parsed.data.email);
    if (!check.valid) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    res.json({
      valid: true,
      email: check.email,
      docId: check.docId,
    });
  });

  app.post('/api/early-access/register-email/prepare', subscribeRateLimiter, async (req, res) => {
    const parsed = waitlistValidateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
      return;
    }

    const check = validateNormalizedCustomerEmail(parsed.data.email);
    if (!check.valid) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    try {
      const settings = await getStoreSettings();
      if (!settings.early_access_enabled) {
        res.status(403).json({ error: 'Early Access registration is currently closed.' });
        return;
      }
      res.json({
        valid: true,
        email: check.email,
        docId: check.docId,
      });
    } catch (err) {
      console.error('Prepare Early Access email error:', err);
      res.status(500).json({ error: 'Unable to validate Early Access registration.' });
    }
  });

  const registerEarlyAccessEmailSchema = z
    .object({
      email: z.string().trim().min(5, 'Enter a valid email address.').max(180, 'Email address is too long.'),
      firestore_doc_id: z
        .string()
        .trim()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict();

  app.post('/api/early-access/register-email', subscribeRateLimiter, async (req, res) => {
    const parsed = registerEarlyAccessEmailSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
      return;
    }

    const check = validateNormalizedCustomerEmail(parsed.data.email);
    if (!check.valid) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }

    try {
      const settings = await getStoreSettings();
      if (!settings.early_access_enabled) {
        res.status(403).json({ error: 'Early Access registration is currently closed.' });
        return;
      }

      const reg = await registerEarlyAccessEmailCustomer(
        check.email,
        parsed.data.firestore_doc_id || check.docId
      );

      if (!reg.created) {
        res.status(409).json({
          error: "You're already on the CRESCENT Early Access list!",
          alreadyRegistered: true,
          deliveryStatus: reg.customer.delivery_status,
        });
        return;
      }

      // Verify email provider configuration
      const emailCfg = getEmailNotificationConfig();
      if (!emailCfg.configured) {
        res.status(503).json({
          error:
            'Email delivery service is currently being configured. Your registration has been saved.',
          registered: true,
          deliveryStatus: 'failed',
        });
        return;
      }

      // Verify deliverable password existence
      const deliverablePassword = await getDeliverableStorePassword();
      if (!deliverablePassword) {
        res.status(503).json({
          error:
            'The Early Access password has not been published yet. Your email has been registered.',
          registered: true,
          deliveryStatus: 'failed',
        });
        return;
      }

      // Atomically claim customer row to prevent duplicate sends on concurrent/rapid requests
      const claimed = await claimSingleEarlyAccessCustomerForDelivery(reg.customer.id, true);
      if (!claimed) {
        res.status(409).json({
          error:
            'An email delivery is already in progress for this email address. Please check your inbox shortly.',
          alreadyRegistered: true,
          deliveryStatus: 'sending',
        });
        return;
      }

      // Dispatch Early Access password email automatically via Resend
      const dispatched = await dispatchEmailToClaimedCustomer(
        claimed,
        settings,
        deliverablePassword
      );

      broadcastOwnerEvent('early-access:updated', { email: check.email });

      if (dispatched.sent) {
        res.status(reg.created ? 201 : 200).json({
          registered: true,
          immediateDelivery: true,
          deliveryStatus: 'sent',
          message: 'Your Early Access password has been sent to your email.',
        });
      } else {
        console.error(
          `Early Access password delivery failure for ${check.email}:`,
          dispatched.error
        );
        const userFacingError = dispatched.error
          ? `Delivery failed: ${dispatched.error.replace(/[A-Za-z0-9_-]{20,}/g, '***')}. Please verify your email or try again shortly.`
          : 'Unable to deliver the Early Access password to this email address right now. Please try again shortly.';

        res.status(502).json({
          error: userFacingError,
          registered: true,
          immediateDelivery: false,
          deliveryStatus: 'failed',
        });
      }
    } catch (err) {
      console.error('Register Early Access email error:', err);
      res.status(500).json({ error: 'Unable to complete Early Access email registration.' });
    }
  });

  // ---------- Public Products ----------
  app.get('/api/products', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Vary', 'Cookie');
      const lockCtx = await getPublicLockContext(req);
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Store is currently locked for Early Access.',
          locked: true,
        });
        return;
      }
      const items = await getCachedPublicProducts();
      res.json({ products: items });
    } catch (err) {
      console.error('List products error:', err);
      res.status(500).json({ error: 'Failed to load products.' });
    }
  });

  app.get('/api/products/:id', async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid product identifier.' });
      return;
    }
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Vary', 'Cookie');
      const lockCtx = await getPublicLockContext(req);
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Store is currently locked for Early Access.',
          locked: true,
        });
        return;
      }
      const [product, hiddenSlugs] = await Promise.all([
        getProductById(req.params.id),
        listHiddenCategorySlugs(),
      ]);
      if (
        !product ||
        !product.published ||
        hiddenSlugs.includes(normalizeCategoryIdentity(product.category).slug)
      ) {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      res.json({ product });
    } catch (err) {
      console.error('Load product error:', err);
      res.status(500).json({ error: 'Failed to load product.' });
    }
  });

  // ---------- Firebase Auth Session Sync, Customer Profile & Wishlist ----------
  app.get('/api/auth/session', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = (req.user!.email || '').trim().toLowerCase();
      const profile = await getOrCreateUser(uid, email);
      res.json({
        user: {
          id: uid,
          email,
          role: 'customer',
          full_name: profile.full_name || String(req.user!.name || ''),
        },
        profile,
      });
    } catch (err) {
      console.error('Auth session sync error:', err);
      res.status(500).json({ error: 'Unable to verify session.' });
    }
  });

  app.get('/api/customer/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = (req.user!.email || '').trim().toLowerCase();
      const [profile, customerOrders, wishlistIds, wishlistProducts] = await Promise.all([
        getOrCreateUser(uid, email),
        listOrdersForCustomer(uid),
        listWishlistProductIds(uid),
        listWishlistProducts(uid),
      ]);
      res.json({ profile, orders: customerOrders, wishlistIds, wishlistProducts });
    } catch (err) {
      console.error('Load customer account error:', err);
      res.status(500).json({ error: 'Failed to load account.' });
    }
  });

  app.get('/api/customer/wishlist', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const [productIds, products] = await Promise.all([
        listWishlistProductIds(uid),
        listWishlistProducts(uid),
      ]);
      res.json({ productIds, products });
    } catch (err) {
      console.error('Load wishlist error:', err);
      res.status(500).json({ error: 'Failed to load wishlist.' });
    }
  });

  app.post('/api/customer/wishlist/:productId', requireAuth, async (req: AuthRequest, res) => {
    const productId = req.params.productId;
    if (!isValidIdParam(productId)) {
      res.status(400).json({ error: 'Invalid product identifier.' });
      return;
    }
    try {
      const uid = req.user!.uid;
      const added = await addProductToWishlist(uid, productId);
      if (!added) {
        res.status(404).json({ error: 'Product not found or unavailable.' });
        return;
      }
      const [productIds, products] = await Promise.all([
        listWishlistProductIds(uid),
        listWishlistProducts(uid),
      ]);
      res.status(201).json({ saved: true, productIds, products });
    } catch (err) {
      console.error('Wishlist save error:', err);
      res.status(500).json({ error: 'Failed to save product.' });
    }
  });

  app.delete('/api/customer/wishlist/:productId', requireAuth, async (req: AuthRequest, res) => {
    const productId = req.params.productId;
    if (!isValidIdParam(productId)) {
      res.status(400).json({ error: 'Invalid product identifier.' });
      return;
    }
    try {
      const uid = req.user!.uid;
      await removeProductFromWishlist(uid, productId);
      const [productIds, products] = await Promise.all([
        listWishlistProductIds(uid),
        listWishlistProducts(uid),
      ]);
      res.json({ saved: false, productIds, products });
    } catch (err) {
      console.error('Wishlist remove error:', err);
      res.status(500).json({ error: 'Failed to remove product.' });
    }
  });

  const phoneStringSchema = z
    .string()
    .trim()
    .max(30, 'Phone number is too long.')
    .refine((v) => {
      const digits = countPhoneDigits(v);
      return digits >= 7 && digits <= 15;
    }, 'Enter a valid phone number (7 to 15 digits).');

  const profileUpdateSchema = z.object({
    full_name: z.string().trim().min(2, 'Full name is required.').max(120),
    phone: phoneStringSchema,
    address_line: z.string().trim().max(250),
    city: z.string().trim().max(100),
    country: z.string().trim().max(100),
  });

  app.put('/api/customer/me', requireAuth, async (req: AuthRequest, res) => {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile fields.' });
      return;
    }
    try {
      const uid = req.user!.uid;
      const email = (req.user!.email || '').trim().toLowerCase();
      const profile = await updateUserProfileByUid(uid, email, parsed.data);
      res.json({ profile });
    } catch (err) {
      console.error('Update customer profile error:', err);
      res.status(500).json({ error: 'Failed to update profile.' });
    }
  });

  // ---------- Exclusive NardoPay Card Checkout & Verified Webhooks ----------
  const checkoutItemSchema = z
    .object({
      productId: z.string().min(1).max(100),
      size: z.string().min(1).max(16),
      quantity: z.number().int().min(1).max(20),
    })
    .strict();

  const checkoutSchema = z
    .object({
      customer_email: z.string().trim().email('Valid email address is required.').max(180),
      customer_name: z.string().trim().min(2, 'Full name is required.').max(120),
      customer_phone: phoneStringSchema,
      shipping_address: z.string().trim().min(4, 'Shipping address is required.').max(250),
      shipping_city: z.string().trim().min(2, 'City is required.').max(100),
      shipping_country: z.string().trim().min(2).max(100).default('Morocco'),
      payment_method: z.literal('nardopay').default('nardopay'),
      items: z
        .array(checkoutItemSchema)
        .min(1, 'Your shopping bag is empty.')
        .max(30, 'Maximum 30 line items per checkout.'),
    })
    .strict();

  async function validateAndPriceCartItems(
    requestedItems: Array<{ productId: string; size: string; quantity: number }>,
    opts: { allowSoldOut?: boolean; allowUnpublished?: boolean } = {}
  ): Promise<
    | {
        ok: true;
        items: OrderItem[];
        subtotal: number;
        originalSubtotal: number;
        discountTotal: number;
        total: number;
      }
    | { ok: false; error: string }
  > {
    const mergedMap = new Map<string, { productId: string; size: string; quantity: number }>();
    for (const reqItem of requestedItems) {
      if (!isValidIdParam(reqItem.productId)) {
        return { ok: false, error: 'Invalid product identifier.' };
      }
      const cleanSize = reqItem.size.trim();
      if (!cleanSize) {
        return { ok: false, error: 'Invalid size selected.' };
      }
      const key = `${reqItem.productId}::${cleanSize}`;
      const existing = mergedMap.get(key);
      const nextQty = (existing?.quantity || 0) + reqItem.quantity;
      if (!Number.isInteger(nextQty) || nextQty < 1 || nextQty > 20) {
        return { ok: false, error: 'Quantity per piece size must be between 1 and 20.' };
      }
      mergedMap.set(key, {
        productId: reqItem.productId,
        size: cleanSize,
        quantity: nextQty,
      });
    }

    const verifiedItems: OrderItem[] = [];
    let subtotal = 0;
    let originalSubtotal = 0;

    const hiddenSlugs = opts.allowUnpublished ? [] : await listHiddenCategorySlugs();
    const hiddenCategorySet = new Set(hiddenSlugs);

    for (const reqItem of mergedMap.values()) {
      const product = await getProductById(reqItem.productId);
      if (
        !product ||
        (!opts.allowUnpublished &&
          (!product.published ||
            hiddenCategorySet.has(normalizeCategoryIdentity(product.category).slug)))
      ) {
        return { ok: false, error: 'One of the selected items is no longer available.' };
      }
      if (!opts.allowSoldOut && product.sold_out) {
        return { ok: false, error: `${product.name} is sold out.` };
      }
      if (!product.sizes.includes(reqItem.size)) {
        return { ok: false, error: `Size ${reqItem.size} is not available for ${product.name}.` };
      }

      const unitPrice = Math.round(Number(product.price) * 100) / 100;
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        return { ok: false, error: `${product.name} does not have a valid store price.` };
      }

      const hasCompareAt =
        Boolean(product.show_compare_at_price) &&
        typeof product.compare_at_price === 'number' &&
        Number.isFinite(product.compare_at_price) &&
        product.compare_at_price > unitPrice;
      const originalUnitPrice = hasCompareAt
        ? Math.round(Number(product.compare_at_price) * 100) / 100
        : null;
      const discountPercent =
        originalUnitPrice !== null && originalUnitPrice > unitPrice
          ? Math.round(((originalUnitPrice - unitPrice) / originalUnitPrice) * 100)
          : 0;

      const lineTotal = Math.round(unitPrice * reqItem.quantity * 100) / 100;
      const lineOriginalTotal = Math.round((originalUnitPrice ?? unitPrice) * reqItem.quantity * 100) / 100;

      subtotal += lineTotal;
      originalSubtotal += lineOriginalTotal;
      verifiedItems.push({
        productId: product.id,
        name: product.name,
        price: unitPrice,
        original_price: originalUnitPrice,
        discount_percent: discountPercent,
        line_total: lineTotal,
        size: reqItem.size,
        quantity: reqItem.quantity,
        front_image_url: product.front_image_url,
      });
    }

    const roundedSubtotal = Math.round(subtotal * 100) / 100;
    const roundedOriginalSubtotal = Math.round(originalSubtotal * 100) / 100;
    const discountTotal = Math.max(
      0,
      Math.round((roundedOriginalSubtotal - roundedSubtotal) * 100) / 100
    );
    if (roundedSubtotal <= 0) {
      return { ok: false, error: 'Order total must be greater than zero.' };
    }
    return {
      ok: true,
      items: verifiedItems,
      subtotal: roundedSubtotal,
      originalSubtotal: roundedOriginalSubtotal,
      discountTotal,
      total: roundedSubtotal,
    };
  }

  app.post('/api/checkout/create-payment', checkoutRateLimiter, attachOptionalAuth, async (req: AuthRequest, res) => {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid checkout information.' });
      return;
    }

    try {
      const lockCtx = await getPublicLockContext(req);
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Checkout is unavailable while CRESCENT Early Access lock is active.',
          locked: true,
        });
        return;
      }

      const nardo = getNardoPayConfig();
      if (!nardo.apiConfigured) {
        res.status(503).json({
          error: 'NardoPay card checkout is not configured yet. Set NARDOPAY_API_KEY in server secrets.',
        });
        return;
      }

      const settings = lockCtx.settings;
      const matchedZone = await resolveEnabledShippingZoneForCountry(parsed.data.shipping_country);
      if (!matchedZone) {
        res.status(400).json({
          error:
            'Shipping to this destination is not currently enabled. Select an available destination confirmed by CRESCENT.',
        });
        return;
      }

      const priced = await validateAndPriceCartItems(parsed.data.items);
      if (!priced.ok) {
        res.status(400).json({ error: priced.error });
        return;
      }

      const currency = (settings.currency || 'MAD').trim().toUpperCase();
      const freeShippingEnabled = Boolean(settings.free_shipping_enabled);
      const freeShippingLabel = freeShippingEnabled
        ? (settings.free_shipping_label || '').trim() || 'Free Shipping'
        : '';
      const appliedShippingFee = freeShippingEnabled
        ? 0
        : Math.max(0, Math.round(Number(settings.shipping_fee || 0) * 100) / 100);
      const finalTotal = Math.round((priced.subtotal + appliedShippingFee) * 100) / 100;

      const order = await createOrderRecord({
        customer_id: req.user?.uid ?? null,
        customer_email: parsed.data.customer_email,
        customer_name: parsed.data.customer_name,
        customer_phone: parsed.data.customer_phone,
        shipping_address: parsed.data.shipping_address,
        shipping_city: parsed.data.shipping_city,
        shipping_country: parsed.data.shipping_country,
        shipping_zone_id: matchedZone.id,
        shipping_carrier: matchedZone.carrier_name,
        internal_shipping_cost: matchedZone.internal_cost,
        items: priced.items,
        original_subtotal: priced.originalSubtotal,
        discount_total: priced.discountTotal,
        shipping_fee: appliedShippingFee,
        free_shipping_applied: freeShippingEnabled,
        free_shipping_label: freeShippingLabel,
        subtotal: priced.subtotal,
        total: finalTotal,
        currency,
        payment_method: 'nardopay',
        payment_provider: 'nardopay',
        order_source: 'website',
      });

      const origin = getAppOrigin(req);
      const retryToken = signRetryToken(order.id);
      const description = priced.items
        .map((item) => `${item.name} (${item.size}) x${item.quantity}`)
        .join(', ')
        .slice(0, 240);

      const firstImgRaw = priced.items[0]?.front_image_url || '';
      const resolvedImageUrl = firstImgRaw.startsWith('https://')
        ? firstImgRaw
        : firstImgRaw.startsWith('/') && origin.startsWith('https://')
          ? `${origin}${firstImgRaw}`
          : origin.startsWith('https://')
            ? `${origin}/og-crescent.png`
            : undefined;

      try {
        const linkResult = await createNardoPayPaymentLink({
          orderId: order.id,
          orderNumber: order.order_number,
          amount: finalTotal,
          currency,
          description,
          redirectUrl: `${origin}/payment/result?orderId=${encodeURIComponent(order.id)}&provider=nardopay&rt=${encodeURIComponent(retryToken)}`,
          webhookUrl: `${origin}/api/payments/nardopay/webhook`,
          imageUrl: resolvedImageUrl,
          thankYouMessage: freeShippingEnabled
            ? `Thank you for your CRESCENT order. ${freeShippingLabel} from Morocco.`
            : 'Thank you for your CRESCENT order from Morocco.',
        });

        const updatedOrder =
          (await updateOrderPaymentAndStatus(
            order.id,
            {
              nardopay_link_id: linkResult.linkId,
            },
            true
          )) || {
            ...order,
            nardopay_link_id: linkResult.linkId,
            internal_shipping_cost: matchedZone.internal_cost,
            shipping_zone_id: matchedZone.id,
          };

        broadcastOwnerEvent('order:created', { order: updatedOrder });
        void sendNewOrderPushNotifications(updatedOrder);

        res.json({
          mode: 'nardopay_redirect',
          redirectUrl: linkResult.checkoutUrl,
          orderId: order.id,
          orderNumber: order.order_number,
          retryToken,
          items: priced.items,
          originalSubtotal: priced.originalSubtotal,
          discountTotal: priced.discountTotal,
          shippingFee: appliedShippingFee,
          freeShippingApplied: freeShippingEnabled,
          freeShippingLabel,
          subtotal: priced.subtotal,
          total: finalTotal,
          currency,
        });
      } catch (nardoErr) {
        const errMessage =
          nardoErr instanceof Error ? nardoErr.message : 'Unable to initialize NardoPay checkout.';
        const failedOrder = await updateOrderPaymentAndStatus(
          order.id,
          {
            payment_status: 'failed',
            order_status: 'cancelled',
            failure_reason: errMessage,
          },
          true
        );
        if (failedOrder) {
          broadcastOwnerEvent('order:updated', { order: failedOrder });
        }
        res.status(502).json({
          error: errMessage,
          orderId: order.id,
          orderNumber: order.order_number,
          retryToken,
        });
      }
    } catch (err) {
      console.error('Checkout initialization failed:', err);
      res.status(500).json({ error: 'Checkout initialization failed.' });
    }
  });

  const whatsappCheckoutSchema = z
    .object({
      customer_email: z.string().trim().email('Valid email address is required.').max(180),
      customer_name: z.string().trim().min(2, 'Full name is required.').max(120),
      customer_phone: phoneStringSchema,
      shipping_address: z.string().trim().max(250).optional().default(''),
      shipping_city: z.string().trim().min(2, 'City is required.').max(100),
      shipping_country: z.string().trim().min(2).max(100).default('Morocco'),
      payment_method: z.literal('whatsapp').default('whatsapp'),
      items: checkoutSchema.shape.items,
    })
    .strict();

  app.post('/api/checkout/whatsapp-order', checkoutRateLimiter, attachOptionalAuth, async (req: AuthRequest, res) => {
    const parsed = whatsappCheckoutSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid order information.' });
      return;
    }

    try {
      const lockCtx = await getPublicLockContext(req);
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Checkout is unavailable while CRESCENT Early Access lock is active.',
          locked: true,
        });
        return;
      }

      const settings = lockCtx.settings;
      if (!settings.whatsapp_ordering_enabled) {
        res.status(400).json({ error: 'WhatsApp ordering is currently disabled by the store.' });
        return;
      }

      const effectiveWhatsapp = resolveEffectiveWhatsAppNumber(settings.whatsapp_number);
      const businessDigits = extractWhatsAppDigits(effectiveWhatsapp);
      if (businessDigits.length < 7 || businessDigits.length > 15) {
        res.status(503).json({
          error: 'WhatsApp business number has not been configured in Admin → Store Settings yet.',
        });
        return;
      }

      const matchedZone = await resolveEnabledShippingZoneForCountry(parsed.data.shipping_country);
      if (!matchedZone) {
        res.status(400).json({
          error:
            'Shipping to this destination is not currently enabled. Select an available destination confirmed by CRESCENT.',
        });
        return;
      }

      const priced = await validateAndPriceCartItems(parsed.data.items);
      if (!priced.ok) {
        res.status(400).json({ error: priced.error });
        return;
      }

      const currency = (settings.currency || 'MAD').trim().toUpperCase();
      const freeShippingEnabled = Boolean(settings.free_shipping_enabled);
      const freeShippingLabel = freeShippingEnabled
        ? (settings.free_shipping_label || '').trim() || 'Free Shipping'
        : '';
      const appliedShippingFee = freeShippingEnabled
        ? 0
        : Math.max(0, Math.round(Number(settings.shipping_fee || 0) * 100) / 100);
      const finalTotal = Math.round((priced.subtotal + appliedShippingFee) * 100) / 100;

      const order = await createOrderRecord({
        customer_id: req.user?.uid ?? null,
        customer_email: parsed.data.customer_email,
        customer_name: parsed.data.customer_name,
        customer_phone: parsed.data.customer_phone,
        shipping_address: parsed.data.shipping_address || '',
        shipping_city: parsed.data.shipping_city,
        shipping_country: parsed.data.shipping_country,
        shipping_zone_id: matchedZone.id,
        shipping_carrier: matchedZone.carrier_name,
        internal_shipping_cost: matchedZone.internal_cost,
        items: priced.items,
        original_subtotal: priced.originalSubtotal,
        discount_total: priced.discountTotal,
        shipping_fee: appliedShippingFee,
        free_shipping_applied: freeShippingEnabled,
        free_shipping_label: freeShippingLabel,
        subtotal: priced.subtotal,
        total: finalTotal,
        currency,
        payment_method: 'whatsapp',
        payment_provider: 'whatsapp',
        order_source: 'whatsapp',
      });

      const ownerOrderPayload = {
        ...order,
        shipping_zone_id: matchedZone.id,
        internal_shipping_cost: matchedZone.internal_cost,
      };
      broadcastOwnerEvent('order:created', { order: ownerOrderPayload });
      void sendNewOrderPushNotifications(ownerOrderPayload);

      const retryToken = signRetryToken(order.id);
      const locationText = [
        parsed.data.shipping_address,
        parsed.data.shipping_city,
        parsed.data.shipping_country,
      ]
        .filter((part) => Boolean(part && part.trim()))
        .join(', ');

      const shippingTextLine = freeShippingEnabled
        ? `Shipping: ${freeShippingLabel} (${parsed.data.shipping_country})`
        : appliedShippingFee > 0
          ? `Shipping (${parsed.data.shipping_country}): ${appliedShippingFee} ${currency}`
          : `Shipping (${parsed.data.shipping_country}): Standard Delivery`;

      const lines = [
        `CRESCENT ORDER (${order.order_number})`,
        'Status: Awaiting Owner Verification',
        '',
        'Items:',
        ...priced.items.map((item) => {
          const lineTotal = Math.round(item.price * item.quantity * 100) / 100;
          const discountNote =
            item.original_price && item.original_price > item.price && (item.discount_percent || 0) >= 1
              ? ` (was ${Math.round(item.original_price * item.quantity * 100) / 100} ${currency}, -${item.discount_percent}%)`
              : '';
          return `- ${item.name} (${item.size}) x${item.quantity}: ${lineTotal} ${currency}${discountNote}`;
        }),
        '',
        ...(priced.discountTotal > 0
          ? [
              `Original Subtotal: ${priced.originalSubtotal} ${currency}`,
              `Store Discount: -${priced.discountTotal} ${currency}`,
            ]
          : []),
        shippingTextLine,
        `Total: ${finalTotal} ${currency}`,
        '',
        'Customer Details:',
        `Name: ${parsed.data.customer_name}`,
        `Phone: ${parsed.data.customer_phone}`,
        `Email: ${parsed.data.customer_email}`,
        `Delivery: ${locationText}`,
        '',
        'Note: Final prices, availability, and payment confirmation are verified exclusively by CRESCENT from store records.',
      ];

      const whatsappUrl = `https://wa.me/${businessDigits}?text=${encodeURIComponent(lines.join('\n'))}`;

      res.status(201).json({
        mode: 'whatsapp',
        orderId: order.id,
        orderNumber: order.order_number,
        whatsappUrl,
        retryToken,
        items: priced.items,
        subtotal: priced.subtotal,
        originalSubtotal: priced.originalSubtotal,
        discountTotal: priced.discountTotal,
        shippingFee: appliedShippingFee,
        freeShippingApplied: freeShippingEnabled,
        freeShippingLabel,
        total: finalTotal,
        currency,
        orderStatus: order.order_status,
        paymentStatus: order.payment_status,
        order,
      });
    } catch (err) {
      console.error('WhatsApp order creation failed:', err);
      res.status(500).json({ error: 'Unable to create WhatsApp order.' });
    }
  });

  app.post('/api/checkout/retry-payment', checkoutRateLimiter, attachOptionalAuth, async (req: AuthRequest, res) => {
    const parsed = z
      .object({
        orderId: z.string().min(1).max(100),
        retryToken: z.string().max(256).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || !isValidIdParam(parsed.data.orderId)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }

    try {
      const lockCtx = await getPublicLockContext(req);
      if (lockCtx.isVisitorLocked) {
        res.status(423).json({
          error: 'Checkout is unavailable while CRESCENT Early Access lock is active.',
          locked: true,
        });
        return;
      }

      const nardo = getNardoPayConfig();
      if (!nardo.apiConfigured) {
        res.status(503).json({
          error: 'NardoPay card checkout is not configured yet. Set NARDOPAY_API_KEY in server secrets.',
        });
        return;
      }

      const order = await getOrderById(parsed.data.orderId);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const expectedRetryToken = signRetryToken(order.id);
      const tokenAuthorized = Boolean(
        parsed.data.retryToken && timingSafeEqualStrings(parsed.data.retryToken, expectedRetryToken)
      );
      const userAuthorized = Boolean(
        req.user?.uid && order.customer_id && req.user.uid === order.customer_id
      );
      if (!tokenAuthorized && !userAuthorized) {
        res.status(403).json({ error: 'Unauthorized retry request for this order.' });
        return;
      }

      if (order.payment_method === 'whatsapp') {
        res.status(400).json({ error: 'WhatsApp orders cannot be paid via NardoPay retry links.' });
        return;
      }

      if (order.payment_status === 'paid' || order.payment_status === 'refunded') {
        res.status(409).json({ error: 'This order has already been paid and cannot be retried.' });
        return;
      }

      const priced = await validateAndPriceCartItems(
        order.items.map((item) => ({
          productId: item.productId,
          size: item.size,
          quantity: item.quantity,
        }))
      );
      if (!priced.ok) {
        res.status(400).json({ error: priced.error });
        return;
      }

      const settings = await getStoreSettings();
      const currency = (order.currency || settings.currency || 'MAD').trim().toUpperCase();
      const retryShippingFee = order.free_shipping_applied
        ? 0
        : Math.max(0, Number(order.shipping_fee || settings.shipping_fee || 0));
      const retryTotal = Math.round((priced.subtotal + retryShippingFee) * 100) / 100;

      await updateOrderPaymentAndStatus(order.id, {
        payment_status: 'pending',
        order_status: 'processing',
        failure_reason: null,
        items: priced.items,
        original_subtotal: priced.originalSubtotal,
        discount_total: priced.discountTotal,
        shipping_fee: retryShippingFee,
        subtotal: priced.subtotal,
        total: retryTotal,
        currency,
      });

      const origin = getAppOrigin(req);
      const description = priced.items
        .map((item) => `${item.name} (${item.size}) x${item.quantity}`)
        .join(', ')
        .slice(0, 240);

      try {
        const linkResult = await createNardoPayPaymentLink({
          orderId: order.id,
          orderNumber: order.order_number,
          amount: retryTotal,
          currency,
          description,
          redirectUrl: `${origin}/payment/result?orderId=${encodeURIComponent(order.id)}&provider=nardopay&rt=${encodeURIComponent(expectedRetryToken)}`,
          webhookUrl: `${origin}/api/payments/nardopay/webhook`,
          thankYouMessage: order.free_shipping_applied
            ? `Thank you for your CRESCENT order. ${order.free_shipping_label || 'Free Shipping'} from Morocco.`
            : 'Thank you for your CRESCENT order from Morocco.',
        });

        await updateOrderPaymentAndStatus(order.id, {
          nardopay_link_id: linkResult.linkId,
        });

        res.json({
          mode: 'nardopay_redirect',
          redirectUrl: linkResult.checkoutUrl,
          orderId: order.id,
          orderNumber: order.order_number,
          retryToken: expectedRetryToken,
        });
      } catch (nardoErr) {
        const errMessage =
          nardoErr instanceof Error ? nardoErr.message : 'Unable to re-initialize NardoPay checkout.';
        await updateOrderPaymentAndStatus(order.id, {
          payment_status: 'failed',
          order_status: 'cancelled',
          failure_reason: errMessage,
        });
        res.status(502).json({ error: errMessage });
      }
    } catch (err) {
      console.error('Retry checkout initialization failed:', err);
      res.status(500).json({ error: 'Unable to retry payment.' });
    }
  });

  app.post(
    '/api/payments/nardopay/webhook',
    express.raw({ type: 'application/json', limit: '256kb' }),
    async (req, res) => {
      try {
        const nardo = getNardoPayConfig();
        if (!nardo.webhookConfigured) {
          res.status(503).json({ error: 'NardoPay webhook signing secret is not configured.' });
          return;
        }

        const signature = req.get('X-NardoPay-Signature');
        const eventHeader = String(req.get('X-NardoPay-Event') || '').trim();
        const deliveryId = String(req.get('X-NardoPay-Delivery') || '').trim();
        const rawBody = req.body;

        if (!verifyNardoPayWebhookSignature(rawBody, signature, nardo.webhookSigningSecret)) {
          res.status(401).json({ error: 'Invalid NardoPay webhook signature.' });
          return;
        }

        let payload: {
          event?: unknown;
          transaction_id?: unknown;
          reference?: unknown;
          link_id?: unknown;
          amount?: unknown;
          currency?: unknown;
          status?: unknown;
          reason?: unknown;
          failure_reason?: unknown;
          metadata?: Record<string, unknown>;
        };
        try {
          payload = JSON.parse((rawBody as Buffer).toString('utf8')) as typeof payload;
        } catch {
          res.status(400).json({ error: 'Invalid JSON webhook payload.' });
          return;
        }

        const payloadHash = crypto
          .createHash('sha256')
          .update(rawBody as Buffer)
          .digest('hex');

        const eventType = String(payload.event || eventHeader || '').trim().toLowerCase();
        const statusValue = String(payload.status || '').trim().toLowerCase();
        const transactionId = String(payload.transaction_id || '').trim();
        const reference = String(payload.reference || transactionId || '').trim();
        const linkId = String(payload.link_id || '').trim();

        const isSuccessEvent =
          eventType === 'payment.completed' ||
          statusValue === 'completed' ||
          statusValue === 'paid' ||
          statusValue === 'succeeded';
        const isCancelledEvent =
          eventType === 'payment.cancelled' ||
          eventType === 'payment.canceled' ||
          eventType === 'payment.expired' ||
          statusValue === 'cancelled' ||
          statusValue === 'canceled' ||
          statusValue === 'expired';
        const isFailedEvent =
          eventType === 'payment.failed' || statusValue === 'failed';

        const canonicalEventKey =
          eventType || (isSuccessEvent ? 'payment.completed' : isCancelledEvent ? 'payment.cancelled' : isFailedEvent ? 'payment.failed' : 'unknown');

        const duplicate = await hasProcessedWebhookEvent({
          provider: 'nardopay',
          deliveryId: deliveryId || undefined,
          transactionId: transactionId || reference || undefined,
          eventType: canonicalEventKey,
        });
        if (duplicate) {
          res.status(200).json({ received: true, duplicate: true });
          return;
        }

        const metaOrderId =
          payload.metadata && typeof payload.metadata.order_id === 'string'
            ? payload.metadata.order_id.trim()
            : '';
        const metaOrderNumber =
          payload.metadata && typeof payload.metadata.order_number === 'string'
            ? payload.metadata.order_number.trim()
            : '';

        let order = metaOrderId && isValidIdParam(metaOrderId) ? await getOrderById(metaOrderId) : null;
        if (!order && metaOrderNumber) {
          order = await getOrderByOrderNumber(metaOrderNumber);
        }
        if (!order && linkId) {
          order = await getOrderByNardoPayLinkId(linkId);
        }

        if (!order) {
          res.status(404).json({ error: 'Order reference not found.' });
          return;
        }

        if (order.payment_method !== 'nardopay') {
          await recordWebhookEvent({
            provider: 'nardopay',
            deliveryId,
            eventType: canonicalEventKey,
            transactionId: transactionId || reference,
            orderId: order.id,
            payloadHash,
            status: 'ignored_non_nardopay_order',
          });
          res.status(409).json({ error: 'NardoPay webhook rejected: order is not a card checkout.' });
          return;
        }

        const hasAmount = payload.amount !== undefined && payload.amount !== null && payload.amount !== '';
        const webhookAmount = hasAmount ? Number(payload.amount) : NaN;
        const webhookCurrency = typeof payload.currency === 'string' ? payload.currency.trim().toUpperCase() : '';
        const expectedCurrency = String(order.currency || 'MAD').trim().toUpperCase();

        if (isSuccessEvent) {
          if (!hasAmount || !Number.isFinite(webhookAmount) || Math.abs(webhookAmount - Number(order.total)) > 0.01) {
            res.status(400).json({ error: 'Webhook amount does not match order total.' });
            return;
          }
          if (!webhookCurrency || webhookCurrency !== expectedCurrency) {
            res.status(400).json({ error: 'Webhook currency does not match order currency.' });
            return;
          }
        } else {
          if (hasAmount && (!Number.isFinite(webhookAmount) || Math.abs(webhookAmount - Number(order.total)) > 0.01)) {
            res.status(400).json({ error: 'Webhook amount does not match order total.' });
            return;
          }
          if (webhookCurrency && webhookCurrency !== expectedCurrency) {
            res.status(400).json({ error: 'Webhook currency does not match order currency.' });
            return;
          }
        }

        if (order.payment_status === 'paid') {
          await recordWebhookEvent({
            provider: 'nardopay',
            deliveryId,
            eventType: canonicalEventKey,
            transactionId: transactionId || reference,
            orderId: order.id,
            payloadHash,
            status: 'ignored_already_paid',
          });
          res.status(200).json({ received: true, duplicate: true });
          return;
        }

        if (isSuccessEvent) {
          const tranRef = reference || transactionId || order.nardopay_link_id || order.order_number;
          const paidResult = await markOrderPaidFromVerifiedWebhook(order.id, {
            nardopayTranRef: tranRef,
          });
          await recordWebhookEvent({
            provider: 'nardopay',
            deliveryId,
            eventType: canonicalEventKey,
            transactionId: transactionId || reference,
            orderId: order.id,
            payloadHash,
            status: 'paid',
          });

          let emailSent = false;
          if (paidResult.updated && paidResult.order) {
            broadcastOwnerEvent('order:updated', { order: paidResult.order });
            try {
              const emailOutcome = await sendOrderPaidConfirmationEmail(paidResult.order);
              emailSent = emailOutcome.sent;
              if (!emailOutcome.sent && emailOutcome.error) {
                console.error('Order confirmation email failed:', emailOutcome.error);
              }
            } catch (emailErr) {
              console.error('Order confirmation email unexpected error:', emailErr);
            }
          }

          res.status(200).json({ received: true, status: 'paid', emailSent });
          return;
        }

        if (isFailedEvent || isCancelledEvent) {
          const reasonRaw =
            typeof payload.failure_reason === 'string'
              ? payload.failure_reason
              : typeof payload.reason === 'string'
                ? payload.reason
                : '';
          const failureReason =
            reasonRaw.trim().slice(0, 200) ||
            (isCancelledEvent ? 'Payment was cancelled or expired.' : 'Card payment was declined or failed.');
          const failResult = await markOrderFailedFromVerifiedWebhook(order.id, {
            nardopayTranRef: reference || transactionId || null,
            failureReason,
          });
          if (failResult.updated && failResult.order) {
            broadcastOwnerEvent('order:updated', { order: failResult.order });
          }
          await recordWebhookEvent({
            provider: 'nardopay',
            deliveryId,
            eventType: canonicalEventKey,
            transactionId: transactionId || reference,
            orderId: order.id,
            payloadHash,
            status: isCancelledEvent ? 'cancelled' : 'failed',
          });
          res.status(200).json({ received: true, status: 'failed' });
          return;
        }

        await recordWebhookEvent({
          provider: 'nardopay',
          deliveryId,
          eventType: canonicalEventKey,
          transactionId: transactionId || reference,
          orderId: order.id,
          payloadHash,
          status: 'ignored_unhandled_event',
        });
        res.status(200).json({ received: true, ignored: true });
      } catch (err) {
        console.error('NardoPay webhook error:', err);
        res.status(500).json({ error: 'Webhook processing failed.' });
      }
    }
  );

  app.get('/api/payments/order-status/:orderId', orderStatusRateLimiter, attachOptionalAuth, async (req: AuthRequest, res) => {
    const orderId = String(req.params.orderId || '');
    if (!isValidIdParam(orderId)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }

    try {
      const order = await getOrderById(orderId);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const rt = typeof req.query.rt === 'string' ? req.query.rt : '';
      const hasRetryToken = Boolean(rt && timingSafeEqualStrings(rt, signRetryToken(order.id)));
      const hasCustomerOwnership = Boolean(
        req.user?.uid && order.customer_id && req.user.uid === order.customer_id
      );
      const receiptAuthorized = hasRetryToken || hasCustomerOwnership;

      res.json({
        order: {
          id: order.id,
          order_number: order.order_number,
          items: order.items,
          original_subtotal: order.original_subtotal ?? order.subtotal,
          discount_total: order.discount_total ?? 0,
          shipping_fee: order.shipping_fee ?? 0,
          free_shipping_applied: order.free_shipping_applied !== false,
          free_shipping_label: order.free_shipping_label || '',
          subtotal: order.subtotal,
          total: order.total,
          currency: order.currency,
          payment_method: order.payment_method,
          payment_provider: order.payment_provider,
          payment_status: order.payment_status,
          order_status: order.order_status,
          paytabs_tran_ref: order.nardopay_tran_ref || order.paytabs_tran_ref,
          nardopay_tran_ref: order.nardopay_tran_ref || order.paytabs_tran_ref,
          shipping_carrier: order.shipping_carrier || '',
          tracking_number: order.tracking_number || '',
          failure_reason: order.failure_reason,
          paid_at: order.paid_at,
          can_retry:
            (order.payment_status === 'failed' || order.payment_status === 'pending') &&
            receiptAuthorized,
          receipt_available: receiptAuthorized,
          ...(receiptAuthorized
            ? {
                customer_id: order.customer_id,
                customer_name: order.customer_name,
                customer_email: order.customer_email,
                customer_phone: order.customer_phone,
                shipping_address: order.shipping_address,
                shipping_city: order.shipping_city,
                shipping_country: order.shipping_country,
                receipt_token: rt || signRetryToken(order.id),
              }
            : {}),
          created_at: order.created_at,
        },
      });
    } catch (err) {
      console.error('Order status check failed:', err);
      res.status(500).json({ error: 'Unable to check order status.' });
    }
  });

  app.get('/api/orders/:id/receipt', orderStatusRateLimiter, attachOptionalAuth, async (req: AuthRequest, res) => {
    const orderId = String(req.params.id || '');
    if (!isValidIdParam(orderId)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }

    try {
      const order = await getOrderById(orderId);
      if (!order) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }

      const authHeader = String(req.get('authorization') || '');
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const ownerCheck = bearerToken ? await verifyOwnerSessionFromToken(bearerToken) : null;
      const ownerAuthorized = Boolean(ownerCheck?.valid);

      const rtRaw =
        typeof req.query.rt === 'string'
          ? req.query.rt
          : typeof req.query.token === 'string'
            ? req.query.token
            : '';
      const tokenAuthorized = Boolean(
        rtRaw && timingSafeEqualStrings(rtRaw, signRetryToken(order.id))
      );
      const customerAuthorized = Boolean(
        req.user?.uid && order.customer_id && req.user.uid === order.customer_id
      );

      if (!ownerAuthorized && !tokenAuthorized && !customerAuthorized) {
        if (!bearerToken && !rtRaw) {
          res.status(401).json({ error: 'Authorization required to access this receipt.' });
        } else {
          res.status(403).json({ error: 'You do not have permission to view this receipt.' });
        }
        return;
      }

      res.json({ order });
    } catch (err) {
      console.error('Load order receipt failed:', err);
      res.status(500).json({ error: 'Unable to load receipt.' });
    }
  });

  // ---------- Owner Email + Password Auth & Admin API ----------
  app.get('/api/admin/status', async (_req, res) => {
    try {
      const status = await getAdminAuthStatus();
      res.json(status);
    } catch (err) {
      console.error('Admin status check error:', err);
      res.status(500).json({ error: 'Unable to check owner status.' });
    }
  });

  app.post('/api/admin/setup', authRateLimiter, async (req, res) => {
    const parsed = z
      .object({
        email: z.string().trim().email('Enter a valid owner email address.').max(180),
        passcode: z
          .string()
          .min(8, 'Owner password must be at least 8 characters.')
          .max(128, 'Owner password is too long.'),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credentials.' });
      return;
    }
    try {
      const status = await getAdminAuthStatus();
      if (status.envControlled) {
        res.status(409).json({ error: 'Owner credentials are managed by server configuration.' });
        return;
      }
      if (!status.needsSetup) {
        res.status(409).json({ error: 'Owner credentials have already been claimed.' });
        return;
      }
      const claimed = await claimAdminCredentials(parsed.data.email, parsed.data.passcode);
      if (!claimed) {
        res.status(409).json({ error: 'Owner credentials cannot be claimed with this email or are already claimed.' });
        return;
      }
      const normalizedEmail = parsed.data.email.trim().toLowerCase();
      const token = signOwnerSessionToken(normalizedEmail);
      res.status(201).json({
        token,
        user: { id: 'owner', role: 'owner', email: normalizedEmail },
      });
    } catch (err) {
      console.error('Admin setup error:', err);
      res.status(500).json({ error: 'Unable to claim owner access.' });
    }
  });

  app.post('/api/admin/login', authRateLimiter, async (req, res) => {
    const parsed = z
      .object({
        email: z.string().trim().email('Enter a valid owner email address.').max(180),
        passcode: z.string().min(1, 'Enter your owner password.').max(128),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Email and password are required.' });
      return;
    }
    try {
      const status = await getAdminAuthStatus();
      if (status.needsSetup) {
        res.status(409).json({ error: 'Owner access has not been claimed yet.' });
        return;
      }
      const ok = await verifyAdminCredentials(parsed.data.email, parsed.data.passcode);
      if (!ok) {
        res.status(401).json({ error: 'Incorrect owner email or password.' });
        return;
      }
      const normalizedEmail = (await getOwnerEmail()) || parsed.data.email.trim().toLowerCase();
      const token = signOwnerSessionToken(normalizedEmail);
      res.json({
        token,
        user: { id: 'owner', role: 'owner', email: normalizedEmail },
      });
    } catch (err) {
      console.error('Admin login error:', err);
      res.status(500).json({ error: 'Unable to verify credentials.' });
    }
  });

  app.post('/api/admin/change-passcode', requireOwner, async (req, res) => {
    const parsed = z
      .object({
        currentPasscode: z.string().min(1, 'Current password is required.').max(128),
        newEmail: z.string().trim().email('Enter a valid owner email address.').max(180).optional().or(z.literal('')),
        newPasscode: z
          .string()
          .min(8, 'New password must be at least 8 characters.')
          .max(128, 'New password is too long.')
          .optional()
          .or(z.literal('')),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid credential update.' });
      return;
    }
    const cleanNewEmail = (parsed.data.newEmail || '').trim();
    const cleanNewPass = parsed.data.newPasscode || '';
    if (!cleanNewEmail && !cleanNewPass) {
      res.status(400).json({ error: 'Enter a new email or a new password to update.' });
      return;
    }
    if (cleanNewEmail.toLowerCase() === 'crescentclub12@gmail.com') {
      res.status(400).json({ error: 'The retired administrator email cannot be reassigned.' });
      return;
    }
    try {
      const status = await getAdminAuthStatus();
      if (status.envControlled) {
        res.status(400).json({
          error: 'Owner credentials are currently controlled by server environment secrets.',
        });
        return;
      }
      const ok = await verifyAdminPasscodeOnly(parsed.data.currentPasscode);
      if (!ok) {
        res.status(401).json({ error: 'Current owner password is incorrect.' });
        return;
      }
      await updateAdminCredentials({
        newEmail: cleanNewEmail || undefined,
        newPassword: cleanNewPass || undefined,
      });
      const updatedEmail = await getOwnerEmail();
      const refreshedToken = signOwnerSessionToken(updatedEmail);
      res.json({ updated: true, email: updatedEmail, token: refreshedToken });
    } catch (err) {
      console.error('Update credentials error:', err);
      res.status(500).json({ error: 'Unable to update credentials.' });
    }
  });

  app.get('/api/admin/me', requireOwner, async (_req, res) => {
    try {
      const email = await getOwnerEmail();
      res.json({ user: { id: 'owner', role: 'owner', email } });
    } catch {
      res.json({ user: { id: 'owner', role: 'owner', email: '' } });
    }
  });

  app.post('/api/admin/upload', requireOwner, async (req, res) => {
    const dataUrl = String(req.body?.dataUrl || '');
    if (!dataUrl) {
      res.status(400).json({ error: 'Image payload required.' });
      return;
    }
    try {
      const url = await saveProductImage(dataUrl);
      res.status(201).json({ url });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Image upload failed.' });
    }
  });

  const sizeGuideRowSchema = z
    .object({
      size: z.string().trim().min(1, 'Size label is required.').max(16),
      chest: z.string().trim().max(24).default(''),
      length: z.string().trim().max(24).default(''),
      shoulder: z.string().trim().max(24).default(''),
      sleeve: z.string().trim().max(24).default(''),
    })
    .strict();

  const productSchema = z.object({
    name: z.string().trim().min(1, 'Product name is required.').max(140),
    description: z.string().trim().max(4000).default(''),
    category: z.string().trim().max(80).default('Apparel'),
    price: z.number().min(0, 'Price must be 0 or higher.').max(1_000_000),
    compare_at_price: z
      .number()
      .min(0, 'Original price must be 0 or higher.')
      .max(1_000_000)
      .nullable()
      .optional(),
    show_compare_at_price: z.boolean().default(false),
    currency: z.string().trim().min(3).max(5).default('MAD'),
    front_image_url: z.string().trim().max(500).refine(isValidImageUrl, 'Invalid front image URL.').default(''),
    back_image_url: z.string().trim().max(500).refine(isValidImageUrl, 'Invalid back image URL.').default(''),
    sizes: z.array(z.string().trim().min(1).max(16)).min(1, 'At least one size is required.').max(12),
    size_guide: z.array(sizeGuideRowSchema).max(16).optional().default([]),
    published: z.boolean().default(false),
    sold_out: z.boolean().default(false),
    sort_order: z.number().int().min(-10_000).max(10_000).default(0),
  });

  app.get('/api/admin/products', requireOwner, async (_req, res) => {
    try {
      const items = await listProducts(true);
      res.json({ products: items });
    } catch (err) {
      console.error('Admin products load error:', err);
      res.status(500).json({ error: 'Failed to load products.' });
    }
  });

  app.post('/api/admin/products', requireOwner, async (req, res) => {
    const parsed = productSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product data.' });
      return;
    }
    try {
      const product = await createProduct(parsed.data);
      invalidatePublicCache();
      broadcastOwnerEvent('product:updated', { product });
      res.status(201).json({ product });
    } catch (err) {
      console.error('Admin product create error:', err);
      res.status(500).json({ error: 'Failed to create product.' });
    }
  });

  app.put('/api/admin/products/:id', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid product identifier.' });
      return;
    }
    const parsed = productSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid product updates.' });
      return;
    }
    try {
      const product = await updateProduct(req.params.id, parsed.data);
      if (!product) {
        res.status(404).json({ error: 'Product not found.' });
        return;
      }
      invalidatePublicCache();
      broadcastOwnerEvent('product:updated', { product });
      res.json({ product });
    } catch (err) {
      console.error('Admin product update error:', err);
      res.status(500).json({ error: 'Failed to update product.' });
    }
  });

  app.get('/api/admin/categories', requireOwner, async (_req, res) => {
    try {
      const categories = await listAdminCategories();
      res.json({ categories });
    } catch (err) {
      console.error('Admin categories load error:', err);
      res.status(500).json({ error: 'Failed to load categories.' });
    }
  });

  app.put('/api/admin/categories/:slug/visibility', requireOwner, async (req, res) => {
    const rawSlug = String(req.params.slug || '').trim();
    if (!rawSlug || rawSlug.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(rawSlug)) {
      res.status(400).json({ error: 'Invalid category identifier.' });
      return;
    }
    const parsed = z
      .object({
        visible: z.boolean(),
        name: z.string().trim().max(80).optional(),
      })
      .strict()
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid visibility settings.' });
      return;
    }

    try {
      const result = await setCategoryVisibility(rawSlug, parsed.data.visible, parsed.data.name);
      invalidatePublicCache();
      broadcastOwnerEvent('categories:updated', {
        category: result.category,
        categories: result.categories,
      });
      res.json(result);
    } catch (err) {
      console.error('Admin category visibility update error:', err);
      res.status(500).json({ error: 'Failed to update category visibility.' });
    }
  });

  app.delete('/api/admin/products/:id', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid product identifier.' });
      return;
    }
    try {
      await deleteProduct(req.params.id);
      invalidatePublicCache();
      broadcastOwnerEvent('product:deleted', { productId: req.params.id });
      res.json({ deleted: true });
    } catch (err) {
      console.error('Admin product delete error:', err);
      res.status(500).json({ error: 'Failed to delete product.' });
    }
  });

  app.get('/api/admin/orders', requireOwner, async (_req, res) => {
    try {
      const allOrders = await listOrdersForOwner();
      res.json({ orders: allOrders });
    } catch (err) {
      console.error('Admin orders load error:', err);
      res.status(500).json({ error: 'Failed to load orders.' });
    }
  });

  app.patch('/api/admin/orders/:id', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }
    const parsed = z
      .object({
        order_status: z
          .enum([
            'awaiting_verification',
            'processing',
            'confirmed',
            'declined',
            'shipped',
            'delivered',
            'cancelled',
          ])
          .optional(),
        payment_status: z.enum(['pending', 'paid', 'failed', 'refunded']).optional(),
        internal_shipping_cost: z.number().min(0).max(100_000).nullable().optional(),
        shipping_carrier: z.string().trim().max(120).optional(),
        tracking_number: z.string().trim().max(120).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid order update fields.',
      });
      return;
    }
    try {
      const existing = await getOrderById(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (parsed.data.payment_status !== undefined && existing.payment_method !== 'whatsapp') {
        res.status(400).json({
          error: 'Card payment status requires verified NardoPay webhook confirmation and cannot be edited manually.',
        });
        return;
      }

      const nextPaymentStatus = parsed.data.payment_status ?? existing.payment_status;
      const transitioningToPaid = existing.payment_status !== 'paid' && nextPaymentStatus === 'paid';

      let nextOrderStatus = parsed.data.order_status;
      if (
        transitioningToPaid &&
        !nextOrderStatus &&
        (existing.order_status === 'processing' || existing.order_status === 'awaiting_verification')
      ) {
        nextOrderStatus = 'confirmed';
      }

      if (
        nextOrderStatus &&
        nextPaymentStatus !== 'paid' &&
        (nextOrderStatus === 'shipped' || nextOrderStatus === 'delivered')
      ) {
        res.status(400).json({
          error: 'Unpaid orders cannot be marked shipped or delivered until payment is confirmed.',
        });
        return;
      }

      const order = await updateOrderPaymentAndStatus(
        req.params.id,
        {
          payment_status: parsed.data.payment_status,
          order_status: nextOrderStatus,
          paid_at: transitioningToPaid ? new Date().toISOString() : undefined,
          nardopay_tran_ref:
            transitioningToPaid && !existing.nardopay_tran_ref
              ? `WA-${existing.order_number}`
              : undefined,
          internal_shipping_cost: parsed.data.internal_shipping_cost,
          shipping_carrier: parsed.data.shipping_carrier,
          tracking_number: parsed.data.tracking_number,
        },
        true
      );

      if (order) {
        broadcastOwnerEvent('order:updated', { order });
      }

      if (transitioningToPaid && order) {
        try {
          await sendOrderPaidConfirmationEmail(order);
        } catch (emailErr) {
          console.error('WhatsApp order confirmation email error:', emailErr);
        }
      }

      res.json({ order });
    } catch (err) {
      console.error('Admin order update error:', err);
      res.status(500).json({ error: 'Failed to update order.' });
    }
  });

  app.post('/api/admin/orders/:id/verify-whatsapp', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid order identifier.' });
      return;
    }
    const parsed = z
      .object({
        action: z
          .enum(['confirm_order', 'recalculate_and_confirm'])
          .default('confirm_order'),
        mark_paid: z.boolean().optional().default(false),
      })
      .strict()
      .safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verification payload.' });
      return;
    }

    try {
      const existing = await getOrderById(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Order not found.' });
        return;
      }
      if (existing.payment_method !== 'whatsapp' && existing.order_source !== 'whatsapp') {
        res.status(400).json({
          error: 'Only WhatsApp orders use manual DB price verification.',
        });
        return;
      }

      const livePriced = await validateAndPriceCartItems(
        existing.items.map((item) => ({
          productId: item.productId,
          size: item.size,
          quantity: item.quantity,
        })),
        { allowSoldOut: true, allowUnpublished: true }
      );

      if (!livePriced.ok) {
        res.status(400).json({ error: livePriced.error });
        return;
      }

      const storedSubtotal = Math.round(
        existing.items.reduce(
          (sum, item) => sum + Number(item.price) * Math.max(1, Number(item.quantity || 1)),
          0
        ) * 100
      ) / 100;

      const useLiveTotals = parsed.data.action === 'recalculate_and_confirm';
      const existingShippingFee = Math.max(0, Number(existing.shipping_fee || 0));
      const nextItems = useLiveTotals ? livePriced.items : existing.items;
      const nextSubtotal = useLiveTotals ? livePriced.subtotal : storedSubtotal;
      const nextOriginalSubtotal = useLiveTotals
        ? livePriced.originalSubtotal
        : existing.original_subtotal ?? storedSubtotal;
      const nextDiscountTotal = useLiveTotals
        ? livePriced.discountTotal
        : existing.discount_total ?? 0;
      const nextTotal = Math.round((nextSubtotal + existingShippingFee) * 100) / 100;

      const transitioningToPaid =
        parsed.data.mark_paid === true && existing.payment_status !== 'paid';

      const updatedOrder = await updateOrderPaymentAndStatus(
        existing.id,
        {
          items: nextItems,
          original_subtotal: nextOriginalSubtotal,
          discount_total: nextDiscountTotal,
          subtotal: nextSubtotal,
          total: nextTotal,
          order_status: 'confirmed',
          payment_status: parsed.data.mark_paid ? 'paid' : undefined,
          paid_at: transitioningToPaid ? new Date().toISOString() : undefined,
          nardopay_tran_ref:
            transitioningToPaid && !existing.nardopay_tran_ref
              ? `WA-${existing.order_number}`
              : undefined,
        },
        true
      );

      if (updatedOrder) {
        broadcastOwnerEvent('order:updated', { order: updatedOrder });
      }

      if (transitioningToPaid && updatedOrder) {
        try {
          await sendOrderPaidConfirmationEmail(updatedOrder);
        } catch (emailErr) {
          console.error('WhatsApp order confirmation email error:', emailErr);
        }
      }

      const liveTotalWithShipping =
        Math.round((livePriced.subtotal + existingShippingFee) * 100) / 100;

      res.json({
        order: updatedOrder,
        livePricing: {
          items: livePriced.items,
          subtotal: livePriced.subtotal,
          originalSubtotal: livePriced.originalSubtotal,
          discountTotal: livePriced.discountTotal,
          total: liveTotalWithShipping,
          matchesStoredTotal: Math.abs(livePriced.subtotal - storedSubtotal) < 0.01,
        },
      });
    } catch (err) {
      console.error('WhatsApp order verification error:', err);
      res.status(500).json({ error: 'Unable to verify order against database prices.' });
    }
  });

  // ---------- CRESCENT OWNER Web Push Notifications (VAPID) ----------
  app.get('/api/owner/push/public-key', requireOwner, async (_req, res) => {
    try {
      const { publicKey } = await getOrCreateVapidKeys();
      res.json({ publicKey });
    } catch (err) {
      console.error('VAPID public key load error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to initialize notification keys.',
      });
    }
  });

  app.get('/api/owner/push/diagnostics', requireOwner, async (req: AuthRequest, res) => {
    try {
      const diag = await getPushDiagnostics(req.owner!.email);
      res.json(diag);
    } catch (err) {
      console.error('Push diagnostics error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect push configuration.',
      });
    }
  });

  app.get('/api/owner/push/subscriptions', requireOwner, async (req: AuthRequest, res) => {
    try {
      let subs = await listPushSubscriptions(req.owner!.email);
      if (subs.length === 0) {
        subs = await listPushSubscriptions();
      }
      res.json({
        subscriptions: subs.map((s) => {
          let endpointHost = '';
          try {
            endpointHost = new URL(s.endpoint).host;
          } catch {
            endpointHost = 'push-service';
          }
          return {
            id: s.id,
            deviceLabel: s.deviceLabel || 'Owner Device',
            endpointHost,
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
          };
        }),
      });
    } catch (err) {
      console.error('Load push subscriptions error:', err);
      res.status(500).json({ error: 'Unable to load subscribed devices.' });
    }
  });

  app.delete('/api/owner/push/subscriptions/:id', requireOwner, async (req: AuthRequest, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid subscription identifier.' });
      return;
    }
    try {
      await deletePushSubscriptionById(req.params.id, req.owner!.email);
      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete push subscription error:', err);
      res.status(500).json({ error: 'Unable to remove push subscription.' });
    }
  });

  app.post('/api/owner/push/subscribe', requireOwner, async (req: AuthRequest, res) => {
    const parsed = z
      .object({
        endpoint: z
          .string()
          .trim()
          .url('Invalid push endpoint URL.')
          .max(1000)
          .refine((u) => u.startsWith('https://'), 'Push endpoint must use HTTPS.'),
        keys: z.object({
          p256dh: z.string().trim().min(16).max(512),
          auth: z.string().trim().min(8).max(256),
        }),
        deviceLabel: z.string().trim().max(80).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid push subscription.' });
      return;
    }
    try {
      const saved = await upsertPushSubscription({
        ownerEmail: req.owner!.email,
        endpoint: parsed.data.endpoint,
        p256dh: parsed.data.keys.p256dh,
        auth: parsed.data.keys.auth,
        deviceLabel: parsed.data.deviceLabel || '',
        userAgent: String(req.get('user-agent') || ''),
      });
      res.status(201).json({
        subscribed: true,
        subscription: {
          id: saved.id,
          deviceLabel: saved.deviceLabel || 'Owner Device',
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
        },
      });
    } catch (err) {
      console.error('Save push subscription error:', err);
      res.status(500).json({
        error:
          err instanceof Error ? err.message : 'Unable to save device notification subscription.',
      });
    }
  });

  app.post('/api/owner/push/unsubscribe', requireOwner, async (req: AuthRequest, res) => {
    const parsed = z
      .object({
        id: z.string().trim().max(100).optional(),
        endpoint: z.string().trim().max(1000).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success || (!parsed.data.id && !parsed.data.endpoint)) {
      res.status(400).json({ error: 'Subscription ID or endpoint required.' });
      return;
    }
    try {
      if (parsed.data.id && isValidIdParam(parsed.data.id)) {
        await deletePushSubscriptionById(parsed.data.id, req.owner!.email);
      } else if (parsed.data.endpoint) {
        await deletePushSubscriptionByEndpoint(parsed.data.endpoint);
      }
      res.json({ unsubscribed: true });
    } catch (err) {
      console.error('Remove push subscription error:', err);
      res.status(500).json({ error: 'Unable to remove push subscription.' });
    }
  });

  app.post('/api/owner/push/test', requireOwner, async (_req, res) => {
    try {
      const result = await sendTestPushNotification();
      if (result.totalSubscriptions > 0 && result.sent === 0 && (result.failed > 0 || result.removed > 0)) {
        const firstErr = result.errors[0];
        res.status(502).json({
          ...result,
          error: firstErr
            ? `Push gateway rejected delivery (${firstErr.endpointHost} ${firstErr.statusCode || 'ERR'}): ${firstErr.message}`
            : 'Push gateway failed to deliver the test notification.',
        });
        return;
      }
      res.json(result);
    } catch (err) {
      console.error('Send test push error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to dispatch test notification.',
      });
    }
  });

  app.get('/api/admin/shipping-zones', requireOwner, async (_req, res) => {
    try {
      const zones = await listAdminShippingZones();
      res.json({ zones });
    } catch (err) {
      console.error('Admin shipping zones load error:', err);
      res.status(500).json({ error: 'Failed to load shipping zones.' });
    }
  });

  app.put('/api/admin/shipping-zones/:id', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid shipping zone identifier.' });
      return;
    }
    const parsed = z
      .object({
        enabled: z.boolean().optional(),
        internal_cost: z.number().min(0).max(100_000).nullable().optional(),
        cost_currency: z.string().trim().min(3).max(5).optional(),
        carrier_name: z.string().trim().max(120).optional(),
        delivery_estimate: z.string().trim().max(120).optional(),
        duties_included: z.boolean().optional(),
        supported_countries: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
        notes: z.string().trim().max(400).optional(),
      })
      .strict()
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid shipping zone configuration.' });
      return;
    }
    try {
      const zone = await updateShippingZone(req.params.id, parsed.data);
      if (!zone) {
        res.status(404).json({ error: 'Shipping zone not found.' });
        return;
      }
      invalidatePublicCache();
      res.json({ zone });
    } catch (err) {
      console.error('Admin shipping zone update error:', err);
      res.status(500).json({ error: 'Failed to update shipping zone.' });
    }
  });

  app.get('/api/admin/subscribers', requireOwner, async (_req, res) => {
    try {
      const subscribers = await listSubscribers();
      res.json({ subscribers });
    } catch (err) {
      console.error('Admin subscribers load error:', err);
      res.status(500).json({ error: 'Failed to load subscribers.' });
    }
  });

  app.delete('/api/admin/subscribers/:id', requireOwner, async (req, res) => {
    if (!isValidIdParam(req.params.id)) {
      res.status(400).json({ error: 'Invalid subscriber identifier.' });
      return;
    }
    try {
      await deleteSubscriber(req.params.id);
      res.json({ deleted: true });
    } catch (err) {
      console.error('Admin subscriber delete error:', err);
      res.status(500).json({ error: 'Failed to delete subscriber.' });
    }
  });

  app.get('/api/admin/early-access/deliveries', requireOwner, async (_req, res) => {
    try {
      const [settings, customers, deliverablePassword] = await Promise.all([
        getStoreSettings(),
        listEarlyAccessEmailCustomers(),
        getDeliverableStorePassword(),
      ]);
      const summary = buildEarlyAccessScheduleSummary(
        settings,
        customers,
        Date.now(),
        deliverablePassword
      );
      res.json({
        summary,
        customers,
        deliverable_password: deliverablePassword || '',
      });
    } catch (err) {
      console.error('Admin early-access deliveries load error:', err);
      res.status(500).json({ error: 'Failed to load Early Access password delivery status.' });
    }
  });

  app.post('/api/admin/early-access/deliveries/run', requireOwner, async (req, res) => {
    try {
      const force = Boolean(req.query.force === 'true' || req.body?.force === true);
      const result = await runEarlyAccessPasswordScheduler({
        trigger: force ? 'manual-force' : 'manual',
        force,
      });
      const [settings, customers, deliverablePassword] = await Promise.all([
        getStoreSettings(),
        listEarlyAccessEmailCustomers(),
        getDeliverableStorePassword(),
      ]);
      const summary = buildEarlyAccessScheduleSummary(
        settings,
        customers,
        Date.now(),
        deliverablePassword
      );
      res.json({ result, summary, customers, deliverable_password: deliverablePassword || '' });
    } catch (err) {
      console.error('Manual early-access scheduler run error:', err);
      res.status(500).json({ error: 'Failed to execute Early Access delivery check.' });
    }
  });

  app.post('/api/admin/early-access/deliveries/send-all-now', requireOwner, async (_req, res) => {
    try {
      const result = await runEarlyAccessPasswordScheduler({ trigger: 'owner-force-all', force: true });
      const [settings, customers, deliverablePassword] = await Promise.all([
        getStoreSettings(),
        listEarlyAccessEmailCustomers(),
        getDeliverableStorePassword(),
      ]);
      const summary = buildEarlyAccessScheduleSummary(
        settings,
        customers,
        Date.now(),
        deliverablePassword
      );
      broadcastOwnerEvent('early-access:updated', { forceSent: true, count: result.sent });
      res.json({ result, summary, customers, deliverable_password: deliverablePassword || '' });
    } catch (err) {
      console.error('Force send all early-access error:', err);
      res.status(500).json({ error: 'Failed to dispatch Early Access passwords immediately.' });
    }
  });

  app.post('/api/admin/early-access/test-email', requireOwner, async (req: AuthRequest, res) => {
    const parsed = z
      .object({
        email: z.string().trim().email('Enter a valid test email address.').optional(),
      })
      .safeParse(req.body);

    const testEmail = parsed.success && parsed.data.email ? parsed.data.email : (req.owner?.email || 'access@crescentclub.store');

    const emailCfg = getEmailNotificationConfig();
    if (!emailCfg.configured) {
      res.status(400).json({ error: 'RESEND_API_KEY is not configured yet.' });
      return;
    }

    const deliverablePassword = await getDeliverableStorePassword();
    if (!deliverablePassword) {
      res.status(400).json({ error: 'Save an Early Access password in Settings before sending a test email.' });
      return;
    }

    try {
      const settings = await getStoreSettings();
      const timeZone = resolveValidTimeZone(settings.launch_timezone || DEFAULT_LAUNCH_TIMEZONE);
      const launchFormatted = formatCasablancaDateTime(settings.launch_date_iso, timeZone);
      const storefrontUrl = getScheduledEmailStorefrontUrl();

      const result = await sendEarlyAccessPasswordEmail({
        to: testEmail,
        password: deliverablePassword,
        storefrontUrl,
        launchFormatted,
        idempotencyKey: `crescent-test-${Date.now()}`,
      });

      if (result.sent) {
        res.json({
          success: true,
          message: `Test email successfully sent to ${testEmail}.`,
          messageId: result.messageId,
        });
      } else {
        res.status(502).json({
          error: result.error || 'Failed to send test email via Resend.',
        });
      }
    } catch (err) {
      console.error('Send test email error:', err);
      res.status(500).json({ error: 'Failed to send test email.' });
    }
  });

  app.post('/api/admin/early-access/password', requireOwner, async (req, res) => {
    const parsed = z
      .object({
        password: z.string().trim().min(1, 'Password cannot be empty.').max(120, 'Password is too long.'),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid password.' });
      return;
    }
    try {
      await updateStoreSettings({
        store_access_password: parsed.data.password,
      });
      const [settings, customers, deliverablePassword] = await Promise.all([
        getStoreSettings(),
        listEarlyAccessEmailCustomers(),
        getDeliverableStorePassword(),
      ]);
      const summary = buildEarlyAccessScheduleSummary(
        settings,
        customers,
        Date.now(),
        deliverablePassword
      );
      broadcastOwnerEvent('early-access:updated', { passwordUpdated: true });
      res.json({
        success: true,
        message: 'Early Access password saved and ready for automated delivery.',
        deliverable_password: deliverablePassword || parsed.data.password,
        summary,
      });
    } catch (err) {
      console.error('Update early-access password error:', err);
      res.status(500).json({ error: 'Failed to update Early Access password.' });
    }
  });

  app.post('/api/admin/early-access/schedule', requireOwner, async (req, res) => {
    const parsed = z
      .object({
        scheduled_delivery_iso: z.string().trim().max(40).optional(),
        launch_date_iso: z.string().trim().max(40).optional(),
        password_delivery_offset_minutes: z.number().int().min(0).max(1_000_000).optional(),
        auto_password_delivery_enabled: z.boolean().optional(),
        immediate_mode: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid schedule parameters.' });
      return;
    }
    try {
      const patch: Parameters<typeof updateStoreSettings>[0] = {};
      if (parsed.data.auto_password_delivery_enabled !== undefined) {
        patch.auto_password_delivery_enabled = parsed.data.auto_password_delivery_enabled;
      }
      if (parsed.data.launch_date_iso) {
        patch.launch_date_iso = parsed.data.launch_date_iso;
      }
      if (parsed.data.scheduled_delivery_iso) {
        patch.scheduled_delivery_iso = parsed.data.scheduled_delivery_iso;
      }
      if (parsed.data.password_delivery_offset_minutes !== undefined) {
        patch.password_delivery_offset_minutes = parsed.data.password_delivery_offset_minutes;
      }
      if (parsed.data.immediate_mode) {
        patch.password_delivery_offset_minutes = 0;
        patch.launch_date_iso = new Date(Date.now() - 60_000).toISOString().slice(0, 19);
      }
      const updatedSettings = await updateStoreSettings(patch);
      void runEarlyAccessPasswordScheduler({ trigger: 'schedule-update' });
      const [customers, deliverablePassword] = await Promise.all([
        listEarlyAccessEmailCustomers(),
        getDeliverableStorePassword(),
      ]);
      const summary = buildEarlyAccessScheduleSummary(
        updatedSettings,
        customers,
        Date.now(),
        deliverablePassword
      );
      broadcastOwnerEvent('early-access:updated', { scheduleUpdated: true });
      res.json({
        success: true,
        message: 'Early Access delivery timing updated successfully.',
        settings: updatedSettings,
        summary,
        deliverable_password: deliverablePassword || '',
      });
    } catch (err) {
      console.error('Update early-access schedule error:', err);
      res.status(500).json({ error: 'Failed to update Early Access schedule.' });
    }
  });

  app.post('/api/admin/early-access/deliveries/:id/retry', requireOwner, async (req, res) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.id)) {
      res.status(400).json({ error: 'Invalid customer identifier.' });
      return;
    }
    try {
      const settings = await getStoreSettings();
      if (!settings.early_access_enabled) {
        res.status(400).json({ error: 'Early Access is currently disabled.' });
        return;
      }
      const emailCfg = getEmailNotificationConfig();
      if (!emailCfg.configured) {
        res.status(400).json({ error: 'RESEND_API_KEY is not configured yet.' });
        return;
      }
      const deliverablePassword = await getDeliverableStorePassword();
      if (!deliverablePassword) {
        res.status(400).json({ error: 'Save an Early Access password in Settings before sending.' });
        return;
      }
      const claimed = await claimSingleEarlyAccessCustomerForDelivery(req.params.id, true);
      if (!claimed) {
        res.status(409).json({
          error: 'Customer has already received the password or is currently sending.',
        });
        return;
      }
      const dispatched = await dispatchEmailToClaimedCustomer(claimed, settings, deliverablePassword);
      broadcastOwnerEvent('early-access:updated', { id: req.params.id });
      res.json({ sent: dispatched.sent, customer: dispatched.customer, error: dispatched.error });
    } catch (err) {
      console.error('Retry early-access delivery error:', err);
      res.status(500).json({ error: 'Failed to retry password delivery.' });
    }
  });

  app.delete('/api/admin/early-access/deliveries/:id', requireOwner, async (req, res) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.id)) {
      res.status(400).json({ error: 'Invalid customer identifier.' });
      return;
    }
    try {
      await deleteEarlyAccessEmailCustomer(req.params.id);
      broadcastOwnerEvent('early-access:updated', { id: req.params.id, deleted: true });
      res.json({ deleted: true });
    } catch (err) {
      console.error('Delete early-access customer error:', err);
      res.status(500).json({ error: 'Failed to remove customer.' });
    }
  });

  app.post('/api/internal/early-access/run-scheduler', async (req: AuthRequest, res) => {
    const cronSecret = (process.env.CRON_SECRET || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : '';

    const validCron = Boolean(cronSecret && bearer && timingSafeEqualStrings(bearer, cronSecret));
    if (!validCron) {
      const ownerCheck = bearer ? await verifyOwnerSessionFromToken(bearer) : { valid: false };
      if (!ownerCheck.valid) {
        res.status(401).json({ error: 'Unauthorized scheduler request.' });
        return;
      }
    }

    const result = await runEarlyAccessPasswordScheduler({ trigger: 'cron' });
    res.json(result);
  });

  app.get('/api/admin/settings', requireOwner, async (_req, res) => {
    try {
      const [settings, deliverablePassword] = await Promise.all([
        getStoreSettings(),
        getDeliverableStorePassword(),
      ]);
      res.json({ settings, deliverable_password: deliverablePassword || '' });
    } catch (err) {
      console.error('Admin settings load error:', err);
      res.status(500).json({ error: 'Failed to load settings.' });
    }
  });

  app.put('/api/admin/settings', requireOwner, async (req, res) => {
    const parsed = z
      .object({
        early_access_enabled: z.boolean().optional(),
        show_countdown: z.boolean().optional(),
        show_store_password_box: z.boolean().optional(),
        show_stay_updated_section: z.boolean().optional(),
        launch_date_iso: z.string().trim().max(40).optional(),
        launch_timezone: z.string().trim().min(2).max(60).optional(),
        store_visible: z.boolean().optional(),
        allow_prelaunch_preview: z.boolean().optional(),
        store_password_enabled: z.boolean().optional(),
        store_access_password: z.string().trim().max(120).optional(),
        scheduled_delivery_iso: z.string().trim().max(40).optional(),
        password_delivery_offset_minutes: z.number().int().min(0).max(1_000_000).optional(),
        auto_password_delivery_enabled: z.boolean().optional(),
        currency: z.string().trim().min(3).max(5).optional(),
        brand_tagline: z.string().trim().max(180).optional(),
        announcement_text: z.string().trim().max(240).optional(),
        site_title: z.string().trim().max(120).optional(),
        site_description: z.string().trim().max(320).optional(),
        og_image_url: z
          .string()
          .trim()
          .max(500)
          .refine(
            isValidImageUrl,
            'OG:Image URL must be an https://, http://, /og-crescent.png, or uploaded /api/media/ image URL.'
          )
          .optional(),
        header_location_label: z.string().trim().max(80).optional(),
        homepage_cta_label: z.string().trim().max(40).optional(),
        footer_about_text: z.string().trim().max(500).optional(),
        instagram_handle: z.string().trim().max(60).optional(),
        instagram_url: z
          .string()
          .trim()
          .max(300)
          .refine(isValidExternalHttpUrl, 'Instagram URL must start with https:// or http://.')
          .optional(),
        early_access_badge: z.string().trim().max(60).optional(),
        early_access_heading: z.string().trim().max(100).optional(),
        early_access_message: z.string().trim().max(400).optional(),
        early_access_cta_label: z.string().trim().max(40).optional(),
        free_shipping_enabled: z.boolean().optional(),
        free_shipping_label: z.string().trim().max(80).optional(),
        shipping_fee: z.number().min(0).max(100_000).optional(),
        whatsapp_ordering_enabled: z.boolean().optional(),
        whatsapp_number: z
          .string()
          .trim()
          .max(30)
          .refine((val) => {
            if (!val) return true;
            const trimmed = val.trim();
            if (trimmed.startsWith('0') && !trimmed.startsWith('00')) {
              return false;
            }
            const digits = extractWhatsAppDigits(val);
            return digits.length >= 7 && digits.length <= 15 && !digits.startsWith('0');
          }, 'Include your international country code without a leading 0 (e.g. +212 612 345 678).')
          .optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid store settings.' });
      return;
    }
    try {
      const prevSettings = await getStoreSettings();
      const settings = await updateStoreSettings(parsed.data);
      const lockSettingsChanged =
        prevSettings.early_access_enabled !== settings.early_access_enabled ||
        prevSettings.store_password_enabled !== settings.store_password_enabled ||
        prevSettings.store_visible !== settings.store_visible ||
        prevSettings.allow_prelaunch_preview !== settings.allow_prelaunch_preview ||
        Boolean(parsed.data.store_access_password?.trim());

      if (lockSettingsChanged) {
        storeLockEpoch += 1;
        res.setHeader('Set-Cookie', buildStoreUnlockCookieHeader('', req, 0));
      }

      invalidatePublicCache();
      void runEarlyAccessPasswordScheduler({ trigger: 'settings-update' });
      const [effectiveWhatsapp, deliverablePassword] = await Promise.all([
        resolveEffectiveWhatsAppNumber(settings.whatsapp_number),
        getDeliverableStorePassword(),
      ]);
      res.json({
        settings: {
          ...settings,
          whatsapp_number: effectiveWhatsapp,
        },
        deliverable_password: deliverablePassword || '',
      });
    } catch (err) {
      console.error('Admin settings update error:', err);
      res.status(500).json({ error: 'Failed to update store settings.' });
    }
  });

  // Return JSON 404 for unknown API paths instead of falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Error handler for malformed JSON, oversized payloads, and unexpected server errors
  app.use((err: unknown, req: Request, res: Response, _next: () => void) => {
    const statusErr = err as { type?: string; status?: number; message?: string };
    if (statusErr?.type === 'entity.too.large' || statusErr?.status === 413) {
      console.warn(
        `[413] Payload too large on ${req.method} ${req.originalUrl} (content-type=${String(req.get('content-type') || 'none')}, content-length=${String(req.get('content-length') || 'unknown')})`
      );
      res.status(413).json({ error: 'Request payload is too large.' });
      return;
    }
    if (err instanceof SyntaxError && statusErr?.status === 400) {
      console.warn(
        `[400] Invalid JSON request body on ${req.method} ${req.originalUrl} (type=${statusErr.type || 'syntax'}, content-type=${String(req.get('content-type') || 'none')}, content-length=${String(req.get('content-length') || 'unknown')}): ${statusErr.message || 'SyntaxError'}`
      );
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    console.error('Unhandled request error:', err);
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  const escapeHtmlAttr = (val: string): string =>
    val
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const escapeHtmlText = (val: string): string =>
    val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const getSeoCanonicalBaseOrigin = (): string => {
    const raw = (process.env.CANONICAL_URL || CANONICAL_BASE_URL).trim().replace(/\/+$/, '');
    return raw || CANONICAL_BASE_URL;
  };

  const injectSeoIntoHtml = async (html: string, req: Request): Promise<string> => {
    try {
      const seoOrigin = getSeoCanonicalBaseOrigin();
      const qIdx = req.originalUrl.indexOf('?');
      const pathname = qIdx >= 0 ? req.originalUrl.slice(0, qIdx) : req.originalUrl;
      const search = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
      const [configPayload, lockCtx] = await Promise.all([
        getCachedPublicConfig().catch(() => null),
        getPublicLockContext(req).catch(() => null),
      ]);
      const isVisitorLocked = Boolean(lockCtx?.isVisitorLocked);
      const productsList = isVisitorLocked
        ? []
        : await getCachedPublicProducts().catch(() => []);
      const settings = configPayload?.settings;
      const seo = resolveRouteSeo({
        pathname: isVisitorLocked && pathname !== '/admin' && !pathname.startsWith('/owner') ? '/' : pathname,
        search: isVisitorLocked ? '' : search,
        origin: seoOrigin,
        settings,
        products: productsList,
      });

      const productSlugFromUrl = extractProductSlugFromLocation(pathname);
      const isStorefrontHtml =
        !isVisitorLocked &&
        (pathname === '/store' ||
          pathname.startsWith('/store/collection/') ||
          Boolean(productSlugFromUrl));

      const bootstrapData = configPayload
        ? {
            ...configPayload,
            settings: isVisitorLocked
              ? { ...configPayload.settings, whatsapp_number: '' }
              : configPayload.settings,
            shippingZones: isVisitorLocked ? [] : configPayload.shippingZones,
            hiddenCategories: isVisitorLocked ? [] : configPayload.hiddenCategories,
            storeLocked: Boolean(lockCtx?.storeLocked),
            storeUnlocked: Boolean(lockCtx?.storeUnlocked),
            ...(isStorefrontHtml ? { products: productsList } : {}),
          }
        : null;

      const safeJsonLd = JSON.stringify(seo.jsonLd).replace(/</g, '\\u003c');
      const safeBootstrap = bootstrapData
        ? JSON.stringify(bootstrapData).replace(/</g, '\\u003c')
        : '';
      const firstProductPreload =
        isStorefrontHtml && productsList[0]?.front_image_url?.startsWith('/api/media/')
          ? `<link rel="preload" as="image" href="${escapeHtmlAttr(`${productsList[0].front_image_url}?w=640`)}" fetchpriority="high" />`
          : '';

      const isOwnerPwaRoute = pathname === '/owner' || pathname.startsWith('/owner/');
      const ownerPwaHeadTags = isOwnerPwaRoute
        ? [
            `<link rel="manifest" href="/owner-manifest.webmanifest" />`,
            `<meta name="theme-color" content="#000000" />`,
            `<meta name="mobile-web-app-capable" content="yes" />`,
            `<meta name="apple-mobile-web-app-capable" content="yes" />`,
            `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />`,
            `<meta name="apple-mobile-web-app-title" content="CRESCENT OWNER" />`,
            `<link rel="apple-touch-icon" href="/owner-apple-touch-icon.png" />`,
          ]
        : [];

      const seoBlock = [
        `<title>${escapeHtmlText(seo.title)}</title>`,
        `<meta name="description" content="${escapeHtmlAttr(seo.description)}" />`,
        ...(seo.keywords ? [`<meta name="keywords" content="${escapeHtmlAttr(seo.keywords)}" />`] : []),
        `<meta name="robots" content="${escapeHtmlAttr(seo.robots)}" />`,
        `<link rel="canonical" href="${escapeHtmlAttr(seo.canonicalUrl)}" />`,
        ...ownerPwaHeadTags,
        ...(firstProductPreload ? [firstProductPreload] : []),
        `<meta property="og:type" content="${escapeHtmlAttr(seo.ogType)}" />`,
        `<meta property="og:site_name" content="${escapeHtmlAttr(seo.ogSiteName)}" />`,
        `<meta property="og:title" content="${escapeHtmlAttr(seo.ogTitle)}" />`,
        `<meta property="og:description" content="${escapeHtmlAttr(seo.ogDescription)}" />`,
        `<meta property="og:url" content="${escapeHtmlAttr(seo.canonicalUrl)}" />`,
        `<meta property="og:image" content="${escapeHtmlAttr(seo.ogImage)}" />`,
        `<meta property="og:image:secure_url" content="${escapeHtmlAttr(seo.ogImage)}" />`,
        `<meta property="og:image:type" content="${escapeHtmlAttr(inferImageMimeType(seo.ogImage))}" />`,
        `<meta property="og:image:width" content="1200" />`,
        `<meta property="og:image:height" content="630" />`,
        `<meta property="og:image:alt" content="${escapeHtmlAttr(seo.ogTitle)}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
        `<meta name="twitter:title" content="${escapeHtmlAttr(seo.ogTitle)}" />`,
        `<meta name="twitter:description" content="${escapeHtmlAttr(seo.ogDescription)}" />`,
        `<meta name="twitter:image" content="${escapeHtmlAttr(seo.ogImage)}" />`,
        `<meta name="twitter:image:alt" content="${escapeHtmlAttr(seo.ogTitle)}" />`,
        `<script id="crescent-jsonld" type="application/ld+json">${safeJsonLd}</script>`,
        ...(safeBootstrap
          ? [`<script id="crescent-bootstrap" type="application/json">${safeBootstrap}</script>`]
          : []),
      ].join('\n    ');

      const cleaned = html
        .replace(/<title>[\s\S]*?<\/title>\s*/gi, '')
        .replace(/<meta[^>]+name=["'](?:description|keywords|robots|theme-color|mobile-web-app-capable|apple-mobile-web-app-[^"']+|twitter:[^"']+)["'][^>]*>\s*/gi, '')
        .replace(/<meta[^>]+property=["']og:[^"']+["'][^>]*>\s*/gi, '')
        .replace(/<link[^>]+rel=["'](?:canonical|manifest|apple-touch-icon)["'][^>]*>\s*/gi, '')
        .replace(/<script[^>]+id=["']crescent-jsonld["'][^>]*>[\s\S]*?<\/script>\s*/gi, '')
        .replace(/<script[^>]+id=["']crescent-bootstrap["'][^>]*>[\s\S]*?<\/script>\s*/gi, '');

      return cleaned.replace('<head>', `<head>\n    ${seoBlock}`);
    } catch {
      return html;
    }
  };

  app.get('/robots.txt', (_req, res) => {
    const seoOrigin = getSeoCanonicalBaseOrigin();
    res.type('text/plain').send(
      `User-agent: *\nAllow: /\nAllow: /store\nAllow: /store/collection/\nAllow: /store/product/\nDisallow: /admin\nDisallow: /owner\nDisallow: /account\nDisallow: /payment/result\nDisallow: /api/\n\nSitemap: ${seoOrigin}/sitemap.xml\n`
    );
  });

  app.get('/sitemap.xml', async (req, res) => {
    try {
      const seoOrigin = getSeoCanonicalBaseOrigin();
      const lockCtx = await getPublicLockContext(req).catch(() => null);
      const entries = new Map<string, { lastmod?: string; priority: string; changefreq: string }>();
      entries.set(`${seoOrigin}/`, { priority: '1.0', changefreq: 'daily' });

      if (!lockCtx?.storeLocked) {
        const [productsList, hiddenSlugs] = await Promise.all([
          getCachedPublicProducts().catch(() => []),
          listHiddenCategorySlugs().catch(() => []),
        ]);
        const hiddenSet = new Set(hiddenSlugs);
        entries.set(`${seoOrigin}/store`, { priority: '0.9', changefreq: 'daily' });

        for (const preset of COLLECTION_SEO_CATALOG) {
          if (!hiddenSet.has(preset.slug)) {
            entries.set(`${seoOrigin}/store/collection/${encodeURIComponent(preset.slug)}`, {
              priority: '0.8',
              changefreq: 'daily',
            });
          }
        }
        for (const p of productsList) {
          const catSlug = normalizeCategoryIdentity(p.category).slug;
          if (catSlug && hiddenSet.has(catSlug)) continue;
          if (catSlug) {
            entries.set(`${seoOrigin}/store/collection/${encodeURIComponent(catSlug)}`, {
              priority: '0.8',
              changefreq: 'daily',
            });
          }
          const productSlug = encodeURIComponent(p.slug || p.id);
          const parsedDate = p.updated_at ? new Date(p.updated_at) : null;
          const lastmod =
            parsedDate && !Number.isNaN(parsedDate.getTime())
              ? parsedDate.toISOString().slice(0, 10)
              : undefined;
          entries.set(`${seoOrigin}/store/product/${productSlug}`, {
            lastmod,
            priority: '0.8',
            changefreq: 'weekly',
          });
        }
      }

      const xmlEntries = Array.from(entries.entries())
        .map(([loc, meta]) => {
          const lastmodTag = meta.lastmod ? `<lastmod>${meta.lastmod}</lastmod>` : '';
          return `  <url><loc>${escapeHtmlText(loc)}</loc>${lastmodTag}<changefreq>${meta.changefreq}</changefreq><priority>${meta.priority}</priority></url>`;
        })
        .join('\n');

      res
        .type('application/xml')
        .send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${xmlEntries}\n</urlset>\n`);
    } catch (err) {
      console.error('Sitemap generation failed:', err);
      res.status(500).type('text/plain').send('Unable to generate sitemap');
    }
  });

  // ---------- Vite Dev Middleware / Production Static Hosting ----------
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(async (req, res, next) => {
      const urlPath = req.path;
      const acceptHeader = String(req.headers.accept || '');
      const acceptsHtmlOrCrawler =
        !acceptHeader || acceptHeader.includes('text/html') || acceptHeader.includes('*/*');
      const isHtmlPage =
        req.method === 'GET' &&
        !urlPath.startsWith('/api/') &&
        !urlPath.startsWith('/uploads/') &&
        !urlPath.startsWith('/assets/') &&
        !urlPath.startsWith('/src/') &&
        !urlPath.startsWith('/node_modules/') &&
        !urlPath.startsWith('/@') &&
        urlPath !== '/robots.txt' &&
        urlPath !== '/sitemap.xml' &&
        !/\.[a-zA-Z0-9]+$/.test(urlPath) &&
        acceptsHtmlOrCrawler;

      if (!isHtmlPage) {
        next();
        return;
      }

      try {
        const templatePath = path.resolve(process.cwd(), 'index.html');
        let template = fs.readFileSync(templatePath, 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        const html = await injectSeoIntoHtml(template, req);
        res
          .status(200)
          .set({
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          })
          .end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.resolve(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
        index: false,
      })
    );
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '1d',
      })
    );
    app.get('*', async (req, res) => {
      try {
        const rawHtml = fs.readFileSync(path.resolve(distDir, 'index.html'), 'utf-8');
        const html = await injectSeoIntoHtml(rawHtml, req);
        res
          .status(200)
          .set({
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          })
          .end(html);
      } catch {
        res.sendFile(path.resolve(distDir, 'index.html'));
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`CRESCENT server running on http://0.0.0.0:${PORT}`);
  });

  // Real-time owner WebSocket sync hub (/ws/owner)
  const wss = new WebSocketServer({ noServer: true });
  const wsAliveMap = new WeakMap<WebSocket, boolean>();

  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws/owner') {
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    let authenticated = false;
    wsAliveMap.set(ws, true);

    const authTimer = setTimeout(() => {
      if (!authenticated && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Authentication timeout');
      }
    }, 5_000);

    ws.on('pong', () => {
      wsAliveMap.set(ws, true);
    });

    ws.on('message', async (raw) => {
      try {
        const text = typeof raw === 'string' ? raw : raw.toString('utf8');
        if (text.length > 4096) return;
        const msg = JSON.parse(text) as { type?: string; token?: string };

        if (msg.type === 'auth') {
          const token = typeof msg.token === 'string' ? msg.token.trim() : '';
          const check = await verifyOwnerSessionFromToken(token);
          if (!check.valid || !check.email) {
            ws.close(4001, 'Unauthorized');
            return;
          }
          authenticated = true;
          clearTimeout(authTimer);
          ownerWsClients.add(ws);
          ws.send(JSON.stringify({ type: 'auth:ok', email: check.email }));
          return;
        }

        if (msg.type === 'ping' && authenticated) {
          ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      ownerWsClients.delete(ws);
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      ownerWsClients.delete(ws);
    });
  });

  const wsHeartbeat = setInterval(() => {
    for (const client of ownerWsClients) {
      if (wsAliveMap.get(client) === false) {
        ownerWsClients.delete(client);
        client.terminate();
        continue;
      }
      wsAliveMap.set(client, false);
      try {
        client.ping();
      } catch {
        ownerWsClients.delete(client);
      }
    }
  }, 30_000);

  const bootSchedulerTimer = setTimeout(() => {
    void runEarlyAccessPasswordScheduler({ trigger: 'startup' });
  }, 5_000);

  const earlyAccessSchedulerInterval = setInterval(() => {
    void runEarlyAccessPasswordScheduler({ trigger: 'interval' });
  }, 15_000);

  server.on('close', () => {
    clearTimeout(bootSchedulerTimer);
    clearInterval(earlyAccessSchedulerInterval);
    clearInterval(wsHeartbeat);
    wss.close();
  });

  // Keep-alive must exceed Google Cloud Run / Cloudflare upstream idle timeouts (60s+)
  // and headersTimeout must exceed keepAliveTimeout to prevent premature socket resets / 502s.
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down CRESCENT server gracefully...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

process.on('uncaughtExceptionMonitor', (err) => {
  console.error('Uncaught exception:', err);
});

bootstrap().catch((err) => {
  console.error('Failed to start CRESCENT server:', err);
  process.exit(1);
});
