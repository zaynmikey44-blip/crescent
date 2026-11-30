import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import * as webpush from 'web-push';
import { and, asc, desc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  categoryVisibility,
  earlyAccessCustomers,
  earlyAccessSubscribers,
  orders,
  paymentWebhookEvents,
  products,
  pushSubscriptions,
  shippingZones,
  storeSettings,
  uploadedMedia,
  wishlists,
} from '../src/db/schema.ts';
import {
  DEFAULT_LAUNCH_TIMEZONE,
  DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES,
  getTargetEpochMs,
  resolveValidTimeZone,
} from '../src/lib/countdown.ts';
import {
  COLLECTION_SEO_CATALOG,
  findCollectionPreset,
  slugifyCollection,
} from '../src/lib/seo.ts';
import { optimizeUploadedImageBuffer } from './imageOptimizer.ts';
import type {
  AdminCategorySummary,
  AdminShippingZone,
  EarlyAccessCustomer,
  EarlyAccessSubscriber,
  Order,
  OrderItem,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Product,
  PublicShippingZone,
  SizeGuideRow,
  StoreSettings,
} from '../src/types/crescent.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');

const nowIso = () => new Date().toISOString();

// Password hashing helpers using Node crypto.scrypt (used for Store Early Access Password lock)
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function sanitizeSizeGuideRows(raw: unknown): SizeGuideRow[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const rows: SizeGuideRow[] = [];
  const cleanMeasure = (val: unknown): string =>
    typeof val === 'string' ? val.trim().slice(0, 24) : '';
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const size = typeof obj.size === 'string' ? obj.size.trim().slice(0, 16) : '';
    if (!size) continue;
    const key = size.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      size,
      chest: cleanMeasure(obj.chest),
      length: cleanMeasure(obj.length),
      shoulder: cleanMeasure(obj.shoulder),
      sleeve: cleanMeasure(obj.sleeve),
    });
    if (rows.length >= 16) break;
  }
  return rows;
}

function mapProduct(row: typeof products.$inferSelect): Product {
  let sizes: string[] = [];
  try {
    sizes = JSON.parse(row.sizesJson || '[]');
  } catch {
    sizes = [];
  }
  let sizeGuide: SizeGuideRow[] = [];
  try {
    sizeGuide = sanitizeSizeGuideRows(JSON.parse(row.sizeGuideJson || '[]'));
  } catch {
    sizeGuide = [];
  }
  const rawCompare =
    row.compareAtPrice !== null && row.compareAtPrice !== undefined && Number(row.compareAtPrice) > 0
      ? Number(row.compareAtPrice)
      : null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    category: row.category,
    price: Number(row.price),
    compare_at_price: rawCompare,
    show_compare_at_price: Boolean(row.showCompareAtPrice),
    currency: row.currency,
    front_image_url: row.frontImageUrl,
    back_image_url: row.backImageUrl,
    sizes,
    size_guide: sizeGuide,
    published: Boolean(row.published),
    sold_out: Boolean(row.soldOut),
    sort_order: Number(row.sortOrder || 0),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function mapOrder(row: typeof orders.$inferSelect, includeInternal = false): Order {
  let items: OrderItem[] = [];
  try {
    items = JSON.parse(row.itemsJson || '[]');
  } catch {
    items = [];
  }
  const normalizedMethod = (row.paymentMethod || 'nardopay') as PaymentMethod;
  const normalizedProvider =
    row.paymentProvider ||
    (normalizedMethod === 'nardopay'
      ? 'nardopay'
      : normalizedMethod === 'stripe'
        ? 'stripe'
        : normalizedMethod === 'card_paytabs'
          ? 'paytabs'
          : normalizedMethod);

  const computedOriginalSubtotal =
    Math.round(
      items.reduce((sum, item) => {
        const unitOrig =
          typeof item.original_price === 'number' && item.original_price > Number(item.price)
            ? item.original_price
            : Number(item.price);
        return sum + unitOrig * Math.max(1, Number(item.quantity || 1));
      }, 0) * 100
    ) / 100;

  const resolvedSubtotal = Number(row.subtotal);
  const resolvedOriginalSubtotal =
    row.originalSubtotal !== null && row.originalSubtotal !== undefined
      ? Number(row.originalSubtotal)
      : computedOriginalSubtotal > resolvedSubtotal
        ? computedOriginalSubtotal
        : resolvedSubtotal;
  const resolvedDiscountTotal =
    Number(row.discountTotal || 0) > 0
      ? Number(row.discountTotal)
      : Math.max(0, Math.round((resolvedOriginalSubtotal - resolvedSubtotal) * 100) / 100);

  const base: Order = {
    id: row.id,
    order_number: row.orderNumber,
    customer_id: row.customerId ?? null,
    customer_email: row.customerEmail,
    customer_name: row.customerName,
    customer_phone: row.customerPhone,
    shipping_address: row.shippingAddress,
    shipping_city: row.shippingCity,
    shipping_country: row.shippingCountry,
    items,
    original_subtotal: resolvedOriginalSubtotal,
    discount_total: resolvedDiscountTotal,
    shipping_fee: Number(row.shippingFee || 0),
    free_shipping_applied: row.freeShippingApplied !== false,
    free_shipping_label: row.freeShippingLabel || '',
    subtotal: resolvedSubtotal,
    total: Number(row.total),
    currency: row.currency,
    payment_method: normalizedMethod,
    payment_provider: normalizedProvider,
    order_source: (row.orderSource || '').trim() || (normalizedMethod === 'whatsapp' ? 'whatsapp' : 'website'),
    payment_status: row.paymentStatus as PaymentStatus,
    order_status: row.orderStatus as OrderStatus,
    paytabs_tran_ref: row.paytabsTranRef ?? null,
    nardopay_link_id: row.nardopayLinkId ?? null,
    nardopay_tran_ref: row.nardopayTranRef ?? row.paytabsTranRef ?? null,
    shipping_carrier: row.shippingCarrier || '',
    tracking_number: row.trackingNumber || '',
    failure_reason: row.failureReason ?? null,
    paid_at: row.paidAt ?? null,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };

  if (includeInternal) {
    base.shipping_zone_id = row.shippingZoneId || '';
    base.internal_shipping_cost =
      row.internalShippingCost !== null && row.internalShippingCost !== undefined
        ? Number(row.internalShippingCost)
        : null;
  }

  return base;
}

function mapSettings(row: typeof storeSettings.$inferSelect): StoreSettings {
  return {
    id: row.id,
    early_access_enabled: Boolean(row.earlyAccessEnabled),
    show_countdown: row.showCountdown !== false,
    show_store_password_box: row.showStorePasswordBox !== false,
    show_stay_updated_section: row.showStayUpdatedSection !== false,
    launch_date_iso: row.launchDateIso,
    launch_timezone: row.launchTimezone,
    store_visible: Boolean(row.storeVisible),
    allow_prelaunch_preview: Boolean(row.allowPrelaunchPreview),
    store_password_enabled: Boolean(row.storePasswordEnabled),
    has_store_password: Boolean(row.storePasswordHash && row.storePasswordHash.length > 0),
    has_deliverable_password: Boolean(
      row.storePasswordEncrypted && row.storePasswordEncrypted.length > 0
    ),
    password_delivery_offset_minutes: Number.isFinite(Number(row.passwordDeliveryOffsetMinutes))
      ? Math.max(0, Number(row.passwordDeliveryOffsetMinutes))
      : DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES,
    auto_password_delivery_enabled: row.autoPasswordDeliveryEnabled !== false,
    last_scheduler_run_at: row.lastSchedulerRunAt || '',
    last_scheduler_error: row.lastSchedulerError || '',
    currency: row.currency,
    brand_tagline: row.brandTagline,
    announcement_text: row.announcementText,
    whatsapp_ordering_enabled: Boolean(row.whatsappOrderingEnabled),
    whatsapp_number: row.whatsappNumber || '',
    site_title: row.siteTitle || 'CRESCENT | Moroccan Streetwear Brand',
    site_description:
      row.siteDescription ||
      'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.',
    og_image_url: row.ogImageUrl || '/og-crescent.png',
    header_location_label: row.headerLocationLabel || 'CRESCENT · Casablanca',
    homepage_cta_label: row.homepageCtaLabel || 'ENTER',
    footer_about_text:
      row.footerAboutText ||
      'Independent Casablanca streetwear house. Reconstructed distressed denim, woodland camo underlays, weathered Moroccan archive jerseys, and calligraphic chrome graphics built in limited batches.',
    instagram_handle: row.instagramHandle || '@crescentclub12',
    instagram_url: row.instagramUrl || 'https://www.instagram.com/crescentclub12/',
    early_access_badge: row.earlyAccessBadge || 'Private Access',
    early_access_heading: row.earlyAccessHeading || 'Early Access Locked',
    early_access_message: row.earlyAccessMessage || '',
    early_access_cta_label: row.earlyAccessCtaLabel || 'Notify Me',
    free_shipping_enabled: row.freeShippingEnabled !== false,
    free_shipping_label: (row.freeShippingLabel || '').trim() || 'Free Shipping',
    shipping_fee: Number(row.shippingFee || 0),
    updated_at: row.updatedAt,
  };
}

// ---------- Store Settings ----------
export async function getStoreSettings(): Promise<StoreSettings> {
  try {
    const existing = await db
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);

    if (existing[0]) {
      return mapSettings(existing[0]);
    }

    const inserted = await db
      .insert(storeSettings)
      .values({
        id: 'default',
        earlyAccessEnabled: false,
        showCountdown: true,
        showStorePasswordBox: true,
        showStayUpdatedSection: true,
        launchDateIso: '2027-05-12T00:00:00',
        launchTimezone: 'Africa/Casablanca',
        storeVisible: true,
        allowPrelaunchPreview: true,
        storePasswordEnabled: false,
        storePasswordHash: '',
        adminEmail: '',
        adminPasswordHash: '',
        currency: 'MAD',
        brandTagline: 'Deconstructed Street Armor. Born in Casablanca.',
        announcementText: '',
        paypalEnabled: false,
        paypalHandle: '',
        bankTransferEnabled: false,
        bankName: '',
        bankAccountHolder: '',
        bankRib: '',
        bankIban: '',
        codEnabled: false,
        whatsappOrderingEnabled: true,
        whatsappNumber: '',
        siteTitle: 'CRESCENT | Moroccan Streetwear Brand',
        siteDescription:
          'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.',
        ogImageUrl: '/og-crescent.png',
        headerLocationLabel: 'CRESCENT · Casablanca',
        homepageCtaLabel: 'ENTER',
        footerAboutText:
          'Independent Casablanca streetwear house. Reconstructed distressed denim, woodland camo underlays, weathered Moroccan archive jerseys, and calligraphic chrome graphics built in limited batches.',
        instagramHandle: '@crescentclub12',
        instagramUrl: 'https://www.instagram.com/crescentclub12/',
        earlyAccessBadge: 'Private Access',
        earlyAccessHeading: 'Early Access Locked',
        earlyAccessMessage: '',
        earlyAccessCtaLabel: 'Notify Me',
        freeShippingEnabled: true,
        freeShippingLabel: 'Free Shipping',
        shippingFee: 0,
        updatedAt: nowIso(),
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) {
      return mapSettings(inserted[0]);
    }

    const retry = await db
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);

    return mapSettings(retry[0]);
  } catch (error) {
    console.error('Database query failed in getStoreSettings:', error);
    throw new Error('Unable to load store configuration.', { cause: error });
  }
}

async function getOrCreateDbCipherKey(): Promise<Buffer> {
  await getStoreSettings();
  const rows = await db
    .select({ earlyAccessCipherKey: storeSettings.earlyAccessCipherKey })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);
  const existingHex = (rows[0]?.earlyAccessCipherKey || '').trim();
  if (/^[a-f0-9]{64}$/i.test(existingHex)) {
    return Buffer.from(existingHex, 'hex');
  }
  const generatedHex = crypto.randomBytes(32).toString('hex');
  await db
    .update(storeSettings)
    .set({ earlyAccessCipherKey: generatedHex, updatedAt: nowIso() })
    .where(and(eq(storeSettings.id, 'default'), eq(storeSettings.earlyAccessCipherKey, '')));
  const checkRows = await db
    .select({ earlyAccessCipherKey: storeSettings.earlyAccessCipherKey })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);
  const finalHex = (checkRows[0]?.earlyAccessCipherKey || generatedHex).trim();
  return Buffer.from(finalHex, 'hex');
}

async function resolveCipherKeyForMode(mode: 'env' | 'db'): Promise<Buffer | null> {
  if (mode === 'env') {
    const envSecret = (process.env.EARLY_ACCESS_ENCRYPTION_SECRET || '').trim();
    if (!envSecret) return null;
    return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
  }
  return getOrCreateDbCipherKey();
}

async function encryptEarlyAccessPassword(plaintext: string): Promise<string> {
  const clean = plaintext.trim();
  if (!clean) return '';
  const envSecret = (process.env.EARLY_ACCESS_ENCRYPTION_SECRET || '').trim();
  const mode: 'env' | 'db' = envSecret ? 'env' : 'db';
  const keyBuf = await resolveCipherKeyForMode(mode);
  if (!keyBuf) {
    throw new Error('Unable to resolve Early Access password encryption key.');
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${mode}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

async function decryptEarlyAccessPassword(payload: string): Promise<string | null> {
  const trimmed = (payload || '').trim();
  if (!trimmed) return null;
  const parts = trimmed.split(':');
  if (parts.length !== 4) return null;
  const [modeRaw, ivHex, tagHex, dataHex] = parts;
  if (modeRaw !== 'env' && modeRaw !== 'db') return null;
  const keyBuf = await resolveCipherKeyForMode(modeRaw);
  if (!keyBuf) return null;
  try {
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(tagHex, 'hex');
    const encrypted = Buffer.from(dataHex, 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    return decrypted.trim() || null;
  } catch {
    return null;
  }
}

export async function getDeliverableStorePassword(): Promise<string | null> {
  try {
    await getStoreSettings();
    const rows = await db
      .select({ storePasswordEncrypted: storeSettings.storePasswordEncrypted })
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);
    const encrypted = rows[0]?.storePasswordEncrypted || '';
    if (!encrypted) return null;
    return await decryptEarlyAccessPassword(encrypted);
  } catch (error) {
    console.error('Database query failed in getDeliverableStorePassword:', error);
    return null;
  }
}

export async function updateStoreSettings(
  patch: Partial<StoreSettings> & {
    store_access_password?: string;
    scheduled_delivery_iso?: string;
  }
): Promise<StoreSettings> {
  try {
    const current = await getStoreSettings();
    const rawPassword = patch.store_access_password?.trim() || '';
    const newPassHash = rawPassword.length > 0 ? hashPassword(rawPassword) : undefined;
    const newEncryptedPass =
      rawPassword.length > 0 ? await encryptEarlyAccessPassword(rawPassword) : undefined;

    const resolvedTimezone =
      patch.launch_timezone !== undefined
        ? resolveValidTimeZone(patch.launch_timezone)
        : resolveValidTimeZone(current.launch_timezone || DEFAULT_LAUNCH_TIMEZONE);

    let resolvedLaunchIso =
      patch.launch_date_iso !== undefined ? patch.launch_date_iso.trim() : current.launch_date_iso;

    let resolvedOffset =
      patch.password_delivery_offset_minutes !== undefined &&
      Number.isFinite(Number(patch.password_delivery_offset_minutes))
        ? Math.min(1_000_000, Math.max(0, Math.round(Number(patch.password_delivery_offset_minutes))))
        : current.password_delivery_offset_minutes ?? DEFAULT_PASSWORD_DELIVERY_OFFSET_MINUTES;

    if (patch.scheduled_delivery_iso && patch.scheduled_delivery_iso.trim()) {
      const sendEpoch = getTargetEpochMs(patch.scheduled_delivery_iso.trim(), resolvedTimezone);
      const launchEpoch = getTargetEpochMs(resolvedLaunchIso, resolvedTimezone);
      if (sendEpoch > 0) {
        if (launchEpoch > 0 && sendEpoch <= launchEpoch) {
          resolvedOffset = Math.max(0, Math.round((launchEpoch - sendEpoch) / 60_000));
        } else {
          resolvedLaunchIso = patch.scheduled_delivery_iso.trim();
          resolvedOffset = 0;
        }
      }
    }

    const updateValues: Partial<typeof storeSettings.$inferInsert> = {
      earlyAccessEnabled: patch.early_access_enabled ?? current.early_access_enabled,
      showCountdown: patch.show_countdown ?? current.show_countdown,
      showStorePasswordBox: patch.show_store_password_box ?? current.show_store_password_box,
      showStayUpdatedSection:
        patch.show_stay_updated_section ?? current.show_stay_updated_section,
      launchDateIso: resolvedLaunchIso,
      launchTimezone: resolvedTimezone,
      storeVisible: patch.store_visible ?? current.store_visible,
      allowPrelaunchPreview: patch.allow_prelaunch_preview ?? current.allow_prelaunch_preview,
      storePasswordEnabled: patch.store_password_enabled ?? current.store_password_enabled,
      passwordDeliveryOffsetMinutes: resolvedOffset,
      autoPasswordDeliveryEnabled:
        patch.auto_password_delivery_enabled !== undefined
          ? Boolean(patch.auto_password_delivery_enabled)
          : current.auto_password_delivery_enabled !== false,
      currency: patch.currency ?? current.currency,
      brandTagline: patch.brand_tagline ?? current.brand_tagline,
      announcementText: patch.announcement_text ?? current.announcement_text,
      paypalEnabled: false,
      paypalHandle: '',
      bankTransferEnabled: false,
      bankName: '',
      bankAccountHolder: '',
      bankRib: '',
      bankIban: '',
      codEnabled: false,
      whatsappOrderingEnabled:
        patch.whatsapp_ordering_enabled ?? current.whatsapp_ordering_enabled,
      whatsappNumber:
        patch.whatsapp_number !== undefined
          ? patch.whatsapp_number.trim()
          : current.whatsapp_number,
      siteTitle:
        patch.site_title !== undefined
          ? patch.site_title.trim() || 'CRESCENT | Moroccan Streetwear Brand'
          : current.site_title,
      siteDescription:
        patch.site_description !== undefined
          ? patch.site_description.trim() ||
            'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.'
          : current.site_description,
      ogImageUrl:
        patch.og_image_url !== undefined
          ? patch.og_image_url.trim() || '/og-crescent.png'
          : current.og_image_url,
      headerLocationLabel:
        patch.header_location_label !== undefined
          ? patch.header_location_label.trim() || 'CRESCENT · Casablanca'
          : current.header_location_label,
      homepageCtaLabel:
        patch.homepage_cta_label !== undefined
          ? patch.homepage_cta_label.trim() || 'ENTER'
          : current.homepage_cta_label,
      footerAboutText:
        patch.footer_about_text !== undefined
          ? patch.footer_about_text.trim()
          : current.footer_about_text,
      instagramHandle:
        patch.instagram_handle !== undefined
          ? patch.instagram_handle.trim() || '@crescentclub12'
          : current.instagram_handle,
      instagramUrl:
        patch.instagram_url !== undefined
          ? patch.instagram_url.trim() || 'https://www.instagram.com/crescentclub12/'
          : current.instagram_url,
      earlyAccessBadge:
        patch.early_access_badge !== undefined
          ? patch.early_access_badge.trim() || 'Private Access'
          : current.early_access_badge,
      earlyAccessHeading:
        patch.early_access_heading !== undefined
          ? patch.early_access_heading.trim() || 'Early Access Locked'
          : current.early_access_heading,
      earlyAccessMessage:
        patch.early_access_message !== undefined
          ? patch.early_access_message.trim()
          : current.early_access_message,
      earlyAccessCtaLabel:
        patch.early_access_cta_label !== undefined
          ? patch.early_access_cta_label.trim() || 'Notify Me'
          : current.early_access_cta_label,
      freeShippingEnabled:
        patch.free_shipping_enabled !== undefined
          ? Boolean(patch.free_shipping_enabled)
          : current.free_shipping_enabled,
      freeShippingLabel:
        patch.free_shipping_label !== undefined
          ? patch.free_shipping_label.trim() || 'Free Shipping'
          : current.free_shipping_label,
      shippingFee:
        patch.shipping_fee !== undefined && Number.isFinite(Number(patch.shipping_fee))
          ? Math.max(0, Math.round(Number(patch.shipping_fee) * 100) / 100)
          : current.shipping_fee,
      updatedAt: nowIso(),
    };

    if (newPassHash) {
      updateValues.storePasswordHash = newPassHash;
    }
    if (newEncryptedPass) {
      updateValues.storePasswordEncrypted = newEncryptedPass;
    }

    const updated = await db
      .update(storeSettings)
      .set(updateValues)
      .where(eq(storeSettings.id, 'default'))
      .returning();

    return mapSettings(updated[0]);
  } catch (error) {
    console.error('Database update failed in updateStoreSettings:', error);
    throw new Error('Unable to update store settings.', { cause: error });
  }
}

export async function verifyStoreAccessPassword(candidate: string): Promise<boolean> {
  try {
    const rows = await db
      .select({ storePasswordHash: storeSettings.storePasswordHash })
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);

    const storedHash = rows[0]?.storePasswordHash || '';
    if (!storedHash) return false;
    return verifyPassword(candidate.trim(), storedHash);
  } catch (error) {
    console.error('Database query failed in verifyStoreAccessPassword:', error);
    throw new Error('Unable to verify Early Access password.', { cause: error });
  }
}

export async function getStoreLockVerificationMeta(): Promise<{
  settings: StoreSettings;
  passwordHashFingerprint: string;
}> {
  const settings = await getStoreSettings();
  const rows = await db
    .select({ storePasswordHash: storeSettings.storePasswordHash })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);

  const storedHash = rows[0]?.storePasswordHash || '';
  const passwordHashFingerprint = storedHash
    ? crypto.createHash('sha256').update(storedHash).digest('hex').slice(0, 24)
    : 'none';

  return {
    settings,
    passwordHashFingerprint,
  };
}

const RETIRED_ADMIN_EMAIL = 'crescentclub12@gmail.com';

function normalizeOwnerEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ---------- Owner Email + Password Authentication ----------
export async function getAdminAuthStatus(): Promise<{
  needsSetup: boolean;
  needsEmailBinding: boolean;
  envControlled: boolean;
}> {
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  const envEmail = normalizeOwnerEmail(process.env.ADMIN_EMAIL || '');
  if (envPasscode.length > 0) {
    await getStoreSettings();
    const rows = await db
      .select({ adminEmail: storeSettings.adminEmail })
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);
    const dbEmail = normalizeOwnerEmail(rows[0]?.adminEmail || '');
    return {
      needsSetup: false,
      needsEmailBinding: envEmail.length === 0 && dbEmail.length === 0,
      envControlled: true,
    };
  }
  await getStoreSettings();
  const rows = await db
    .select({
      adminEmail: storeSettings.adminEmail,
      adminPasswordHash: storeSettings.adminPasswordHash,
    })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);

  const hasHash = Boolean(rows[0]?.adminPasswordHash && rows[0].adminPasswordHash.length > 0);
  const hasEmail = Boolean(rows[0]?.adminEmail && rows[0].adminEmail.trim().length > 0);
  return {
    needsSetup: !hasHash,
    needsEmailBinding: hasHash && !hasEmail,
    envControlled: false,
  };
}

export async function getOwnerEmail(): Promise<string> {
  const envEmail = normalizeOwnerEmail(process.env.ADMIN_EMAIL || '');
  if (envEmail) return envEmail;
  await getStoreSettings();
  const rows = await db
    .select({ adminEmail: storeSettings.adminEmail })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);
  return normalizeOwnerEmail(rows[0]?.adminEmail || '');
}

export async function claimAdminCredentials(email: string, password: string): Promise<boolean> {
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) return false;

  const cleanEmail = normalizeOwnerEmail(email);
  if (!cleanEmail || cleanEmail === RETIRED_ADMIN_EMAIL) return false;

  await getStoreSettings();
  const newHash = hashPassword(password);
  const updated = await db
    .update(storeSettings)
    .set({
      adminEmail: cleanEmail,
      adminPasswordHash: newHash,
      updatedAt: nowIso(),
    })
    .where(and(eq(storeSettings.id, 'default'), eq(storeSettings.adminPasswordHash, '')))
    .returning({ id: storeSettings.id });

  return updated.length > 0;
}

export async function verifyAdminCredentials(email: string, password: string): Promise<boolean> {
  const cleanEmail = normalizeOwnerEmail(email);
  if (!cleanEmail || !password) return false;
  if (cleanEmail === RETIRED_ADMIN_EMAIL) return false;

  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  const envEmail = normalizeOwnerEmail(process.env.ADMIN_EMAIL || '');

  if (envPasscode.length > 0) {
    const passMatches = timingSafeEqualStrings(password, envPasscode);
    if (!passMatches) return false;

    if (envEmail.length > 0) {
      return timingSafeEqualStrings(cleanEmail, envEmail);
    }

    await getStoreSettings();
    const rows = await db
      .select({ adminEmail: storeSettings.adminEmail })
      .from(storeSettings)
      .where(eq(storeSettings.id, 'default'))
      .limit(1);
    const dbEmail = normalizeOwnerEmail(rows[0]?.adminEmail || '');
    if (!dbEmail) {
      // Bind email on first sign-in after upgrading from password-only
      await db
        .update(storeSettings)
        .set({ adminEmail: cleanEmail, updatedAt: nowIso() })
        .where(eq(storeSettings.id, 'default'));
      return true;
    }
    return timingSafeEqualStrings(cleanEmail, dbEmail);
  }

  await getStoreSettings();
  const rows = await db
    .select({
      adminEmail: storeSettings.adminEmail,
      adminPasswordHash: storeSettings.adminPasswordHash,
    })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);

  const storedHash = rows[0]?.adminPasswordHash || '';
  if (!storedHash) return false;

  const passMatches = verifyPassword(password, storedHash);
  if (!passMatches) return false;

  const storedEmail = normalizeOwnerEmail(rows[0]?.adminEmail || '');
  if (!storedEmail) {
    // Legacy password-only owner verified password — bind their chosen email now
    await db
      .update(storeSettings)
      .set({ adminEmail: cleanEmail, updatedAt: nowIso() })
      .where(eq(storeSettings.id, 'default'));
    return true;
  }

  return timingSafeEqualStrings(cleanEmail, storedEmail);
}

export async function verifyAdminPasscodeOnly(candidate: string): Promise<boolean> {
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    return timingSafeEqualStrings(candidate, envPasscode);
  }
  await getStoreSettings();
  const rows = await db
    .select({ adminPasswordHash: storeSettings.adminPasswordHash })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);

  const storedHash = rows[0]?.adminPasswordHash || '';
  if (!storedHash) return false;
  return verifyPassword(candidate, storedHash);
}

export async function updateAdminCredentials(opts: {
  newEmail?: string;
  newPassword?: string;
}): Promise<void> {
  await getStoreSettings();
  const updates: Partial<typeof storeSettings.$inferInsert> = {
    updatedAt: nowIso(),
  };
  if (opts.newEmail && opts.newEmail.trim().length > 0) {
    updates.adminEmail = normalizeOwnerEmail(opts.newEmail);
  }
  if (opts.newPassword && opts.newPassword.length > 0) {
    updates.adminPasswordHash = hashPassword(opts.newPassword);
  }
  await db
    .update(storeSettings)
    .set(updates)
    .where(eq(storeSettings.id, 'default'));
}

// ---------- Early Access Subscribers ----------
export async function listSubscribers(): Promise<EarlyAccessSubscriber[]> {
  try {
    const rows = await db
      .select()
      .from(earlyAccessSubscribers)
      .orderBy(desc(earlyAccessSubscribers.createdAt));

    return rows.map((r) => ({
      id: r.id,
      country_code: r.countryCode,
      phone_number: r.phoneNumber,
      full_phone: r.fullPhone,
      created_at: r.createdAt,
    }));
  } catch (error) {
    console.error('Database query failed in listSubscribers:', error);
    throw new Error('Unable to load subscribers.', { cause: error });
  }
}

export async function addSubscriber(
  countryCode: string,
  phoneNumber: string
): Promise<{ created: boolean; subscriber: EarlyAccessSubscriber }> {
  const fullPhone = `${countryCode}${phoneNumber}`;
  try {
    const existing = await db
      .select()
      .from(earlyAccessSubscribers)
      .where(eq(earlyAccessSubscribers.fullPhone, fullPhone))
      .limit(1);

    if (existing[0]) {
      return {
        created: false,
        subscriber: {
          id: existing[0].id,
          country_code: existing[0].countryCode,
          phone_number: existing[0].phoneNumber,
          full_phone: existing[0].fullPhone,
          created_at: existing[0].createdAt,
        },
      };
    }

    const inserted = await db
      .insert(earlyAccessSubscribers)
      .values({
        id: crypto.randomUUID(),
        countryCode,
        phoneNumber,
        fullPhone,
        createdAt: nowIso(),
      })
      .onConflictDoNothing()
      .returning();

    if (!inserted[0]) {
      const dup = await db
        .select()
        .from(earlyAccessSubscribers)
        .where(eq(earlyAccessSubscribers.fullPhone, fullPhone))
        .limit(1);
      return {
        created: false,
        subscriber: {
          id: dup[0].id,
          country_code: dup[0].countryCode,
          phone_number: dup[0].phoneNumber,
          full_phone: dup[0].fullPhone,
          created_at: dup[0].createdAt,
        },
      };
    }

    return {
      created: true,
      subscriber: {
        id: inserted[0].id,
        country_code: inserted[0].countryCode,
        phone_number: inserted[0].phoneNumber,
        full_phone: inserted[0].fullPhone,
        created_at: inserted[0].createdAt,
      },
    };
  } catch (error) {
    console.error('Database insert failed in addSubscriber:', error);
    throw new Error('Unable to register phone number.', { cause: error });
  }
}

export async function deleteSubscriber(id: string): Promise<void> {
  try {
    await db.delete(earlyAccessSubscribers).where(eq(earlyAccessSubscribers.id, id));
  } catch (error) {
    console.error('Database delete failed in deleteSubscriber:', error);
    throw new Error('Unable to delete subscriber.', { cause: error });
  }
}

// ---------- Products ----------
export async function listProducts(includeUnpublished: boolean): Promise<Product[]> {
  try {
    const query = includeUnpublished
      ? db
          .select()
          .from(products)
          .orderBy(asc(products.sortOrder), desc(products.createdAt))
      : db
          .select()
          .from(products)
          .where(eq(products.published, true))
          .orderBy(asc(products.sortOrder), desc(products.createdAt));

    const rows = await query;
    return rows.map(mapProduct);
  } catch (error) {
    console.error('Database query failed in listProducts:', error);
    throw new Error('Unable to load products.', { cause: error });
  }
}

export async function getProductById(id: string): Promise<Product | null> {
  try {
    const rows = await db.select().from(products).where(eq(products.id, id)).limit(1);
    return rows[0] ? mapProduct(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed in getProductById:', error);
    throw new Error('Unable to load product details.', { cause: error });
  }
}

function makeSlug(name: string): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'piece';
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

export async function createProduct(
  input: Omit<Product, 'id' | 'slug' | 'created_at' | 'updated_at'>
): Promise<Product> {
  try {
    const ts = nowIso();
    const compareAtPrice =
      input.compare_at_price !== undefined &&
      input.compare_at_price !== null &&
      Number(input.compare_at_price) > 0
        ? Number(input.compare_at_price)
        : null;
    const inserted = await db
      .insert(products)
      .values({
        id: crypto.randomUUID(),
        name: input.name,
        slug: makeSlug(input.name),
        description: input.description,
        category: input.category,
        price: Number(input.price),
        compareAtPrice,
        showCompareAtPrice: Boolean(input.show_compare_at_price),
        currency: input.currency,
        frontImageUrl: input.front_image_url,
        backImageUrl: input.back_image_url,
        sizesJson: JSON.stringify(input.sizes),
        sizeGuideJson: JSON.stringify(sanitizeSizeGuideRows(input.size_guide)),
        published: Boolean(input.published),
        soldOut: Boolean(input.sold_out),
        sortOrder: Number(input.sort_order) || 0,
        createdAt: ts,
        updatedAt: ts,
      })
      .returning();

    return mapProduct(inserted[0]);
  } catch (error) {
    console.error('Database insert failed in createProduct:', error);
    throw new Error('Unable to create product.', { cause: error });
  }
}

export async function updateProduct(id: string, patch: Partial<Product>): Promise<Product | null> {
  try {
    const existing = await getProductById(id);
    if (!existing) return null;

    const nextCompare =
      patch.compare_at_price === undefined
        ? existing.compare_at_price ?? null
        : patch.compare_at_price === null || Number(patch.compare_at_price) <= 0
          ? null
          : Number(patch.compare_at_price);

    const updated = await db
      .update(products)
      .set({
        name: patch.name ?? existing.name,
        description: patch.description ?? existing.description,
        category: patch.category ?? existing.category,
        price: patch.price !== undefined ? Number(patch.price) : existing.price,
        compareAtPrice: nextCompare,
        showCompareAtPrice:
          patch.show_compare_at_price !== undefined
            ? Boolean(patch.show_compare_at_price)
            : Boolean(existing.show_compare_at_price),
        currency: patch.currency ?? existing.currency,
        frontImageUrl: patch.front_image_url ?? existing.front_image_url,
        backImageUrl: patch.back_image_url ?? existing.back_image_url,
        sizesJson: JSON.stringify(patch.sizes ?? existing.sizes),
        sizeGuideJson: JSON.stringify(
          patch.size_guide !== undefined
            ? sanitizeSizeGuideRows(patch.size_guide)
            : existing.size_guide || []
        ),
        published: patch.published ?? existing.published,
        soldOut: patch.sold_out ?? existing.sold_out,
        sortOrder: patch.sort_order !== undefined ? Number(patch.sort_order) : existing.sort_order,
        updatedAt: nowIso(),
      })
      .where(eq(products.id, id))
      .returning();

    return updated[0] ? mapProduct(updated[0]) : null;
  } catch (error) {
    console.error('Database update failed in updateProduct:', error);
    throw new Error('Unable to update product.', { cause: error });
  }
}

export async function deleteProduct(id: string): Promise<void> {
  try {
    await db.delete(products).where(eq(products.id, id));
  } catch (error) {
    console.error('Database delete failed in deleteProduct:', error);
    throw new Error('Unable to delete product.', { cause: error });
  }
}

// ---------- Cloud-Synced Media Upload Storage ----------
export async function saveProductImage(base64DataUrl: string): Promise<string> {
  const match = /^data:(image\/(jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(base64DataUrl);
  if (!match) {
    throw new Error('Unsupported image format. Please upload JPG, PNG, or WEBP.');
  }
  const rawMimeType = match[1] === 'image/jpg' ? 'image/jpeg' : match[1];
  const rawBuffer = Buffer.from(match[3], 'base64');

  if (rawBuffer.byteLength > 8 * 1024 * 1024) {
    throw new Error('Image exceeds 8MB limit.');
  }

  const optimized = await optimizeUploadedImageBuffer(rawBuffer, rawMimeType);
  const id = `${crypto.randomUUID()}.${optimized.ext}`;

  try {
    await db.insert(uploadedMedia).values({
      id,
      mimeType: optimized.mimeType,
      dataBase64: optimized.buffer.toString('base64'),
      createdAt: nowIso(),
    });
    return `/api/media/${id}`;
  } catch (error) {
    console.error('Database insert failed in saveProductImage:', error);
    throw new Error('Unable to save uploaded image.', { cause: error });
  }
}

export async function getUploadedMediaById(
  id: string
): Promise<{ mimeType: string; buffer: Buffer } | null> {
  try {
    const rows = await db
      .select()
      .from(uploadedMedia)
      .where(eq(uploadedMedia.id, id))
      .limit(1);

    if (rows[0]) {
      return {
        mimeType: rows[0].mimeType,
        buffer: Buffer.from(rows[0].dataBase64, 'base64'),
      };
    }

    // Legacy fallback if a local file exists from earlier session
    const legacyPath = path.resolve(UPLOADS_DIR, id);
    if (legacyPath.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(legacyPath)) {
      const ext = path.extname(id).toLowerCase();
      const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      return {
        mimeType,
        buffer: fs.readFileSync(legacyPath),
      };
    }

    return null;
  } catch (error) {
    console.error('Database query failed in getUploadedMediaById:', error);
    throw new Error('Unable to load media asset.', { cause: error });
  }
}

// ---------- Shipping Zones (Origin: Morocco, Free Shipping Model) ----------
const DEFAULT_SHIPPING_ZONES: Array<typeof shippingZones.$inferInsert> = [
  {
    id: 'morocco',
    countryName: 'Morocco',
    regionGroup: 'Domestic (Origin: Morocco)',
    enabled: true,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: true,
    supportedCountries: '',
    notes: '',
    sortOrder: 0,
    updatedAt: '',
  },
  {
    id: 'france',
    countryName: 'France',
    regionGroup: 'Europe',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 1,
    updatedAt: '',
  },
  {
    id: 'spain',
    countryName: 'Spain',
    regionGroup: 'Europe',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 2,
    updatedAt: '',
  },
  {
    id: 'germany',
    countryName: 'Germany',
    regionGroup: 'Europe',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 3,
    updatedAt: '',
  },
  {
    id: 'united-kingdom',
    countryName: 'United Kingdom',
    regionGroup: 'Europe',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 4,
    updatedAt: '',
  },
  {
    id: 'united-states',
    countryName: 'United States',
    regionGroup: 'North America',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 5,
    updatedAt: '',
  },
  {
    id: 'canada',
    countryName: 'Canada',
    regionGroup: 'North America',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 6,
    updatedAt: '',
  },
  {
    id: 'other',
    countryName: 'Other supported countries',
    regionGroup: 'International',
    enabled: false,
    internalCost: null,
    costCurrency: 'MAD',
    carrierName: '',
    deliveryEstimate: '',
    dutiesIncluded: false,
    supportedCountries: '',
    notes: '',
    sortOrder: 7,
    updatedAt: '',
  },
];

function parseSupportedCountries(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function mapAdminShippingZone(row: typeof shippingZones.$inferSelect): AdminShippingZone {
  return {
    id: row.id,
    country_name: row.countryName,
    region_group: row.regionGroup,
    enabled: Boolean(row.enabled),
    internal_cost:
      row.internalCost !== null && row.internalCost !== undefined ? Number(row.internalCost) : null,
    cost_currency: row.costCurrency || 'MAD',
    carrier_name: row.carrierName || '',
    delivery_estimate: row.deliveryEstimate || '',
    duties_included: Boolean(row.dutiesIncluded),
    supported_countries: parseSupportedCountries(row.supportedCountries || ''),
    notes: row.notes || '',
    sort_order: Number(row.sortOrder || 0),
    updated_at: row.updatedAt,
  };
}

function mapPublicShippingZone(row: typeof shippingZones.$inferSelect): PublicShippingZone {
  return {
    id: row.id,
    country_name: row.countryName,
    region_group: row.regionGroup,
    carrier_name: row.carrierName || '',
    delivery_estimate: row.deliveryEstimate || '',
    duties_included: Boolean(row.dutiesIncluded),
    supported_countries: parseSupportedCountries(row.supportedCountries || ''),
  };
}

let shippingSeeded = false;

export async function ensureShippingZonesSeeded(): Promise<void> {
  if (shippingSeeded) return;
  try {
    const ts = nowIso();
    for (const zone of DEFAULT_SHIPPING_ZONES) {
      await db
        .insert(shippingZones)
        .values({ ...zone, updatedAt: ts })
        .onConflictDoNothing();
    }
    shippingSeeded = true;
  } catch (error) {
    console.error('Failed seeding shipping zones:', error);
    throw new Error('Unable to initialize shipping zones.', { cause: error });
  }
}

export async function listAdminShippingZones(): Promise<AdminShippingZone[]> {
  await ensureShippingZonesSeeded();
  try {
    const rows = await db.select().from(shippingZones).orderBy(asc(shippingZones.sortOrder));
    return rows.map(mapAdminShippingZone);
  } catch (error) {
    console.error('Database query failed in listAdminShippingZones:', error);
    throw new Error('Unable to load shipping zones.', { cause: error });
  }
}

export async function listPublicShippingZones(): Promise<PublicShippingZone[]> {
  await ensureShippingZonesSeeded();
  try {
    const rows = await db
      .select()
      .from(shippingZones)
      .where(eq(shippingZones.enabled, true))
      .orderBy(asc(shippingZones.sortOrder));
    return rows.map(mapPublicShippingZone);
  } catch (error) {
    console.error('Database query failed in listPublicShippingZones:', error);
    throw new Error('Unable to load enabled shipping destinations.', { cause: error });
  }
}

export async function updateShippingZone(
  id: string,
  patch: {
    enabled?: boolean;
    internal_cost?: number | null;
    cost_currency?: string;
    carrier_name?: string;
    delivery_estimate?: string;
    duties_included?: boolean;
    supported_countries?: string[];
    notes?: string;
  }
): Promise<AdminShippingZone | null> {
  await ensureShippingZonesSeeded();
  try {
    const existingRows = await db
      .select()
      .from(shippingZones)
      .where(eq(shippingZones.id, id))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return null;

    const updated = await db
      .update(shippingZones)
      .set({
        enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled,
        internalCost:
          patch.internal_cost !== undefined
            ? patch.internal_cost === null
              ? null
              : Number(patch.internal_cost)
            : existing.internalCost,
        costCurrency:
          patch.cost_currency !== undefined
            ? patch.cost_currency.trim().toUpperCase() || 'MAD'
            : existing.costCurrency,
        carrierName:
          patch.carrier_name !== undefined ? patch.carrier_name.trim() : existing.carrierName,
        deliveryEstimate:
          patch.delivery_estimate !== undefined
            ? patch.delivery_estimate.trim()
            : existing.deliveryEstimate,
        dutiesIncluded:
          patch.duties_included !== undefined
            ? Boolean(patch.duties_included)
            : existing.dutiesIncluded,
        supportedCountries:
          patch.supported_countries !== undefined
            ? patch.supported_countries.map((c) => c.trim()).filter(Boolean).join(', ')
            : existing.supportedCountries,
        notes: patch.notes !== undefined ? patch.notes.trim() : existing.notes,
        updatedAt: nowIso(),
      })
      .where(eq(shippingZones.id, id))
      .returning();

    return updated[0] ? mapAdminShippingZone(updated[0]) : null;
  } catch (error) {
    console.error('Database update failed in updateShippingZone:', error);
    throw new Error('Unable to update shipping zone.', { cause: error });
  }
}

export async function resolveEnabledShippingZoneForCountry(
  countryName: string
): Promise<AdminShippingZone | null> {
  const zones = await listAdminShippingZones();
  const enabledZones = zones.filter((z) => z.enabled);
  if (enabledZones.length === 0) return null;

  const normalized = countryName.trim().toLowerCase();
  if (!normalized) return null;

  const exact = enabledZones.find((z) => z.country_name.toLowerCase() === normalized);
  if (exact) return exact;

  for (const z of enabledZones) {
    if (z.supported_countries.some((c) => c.toLowerCase() === normalized)) {
      return z;
    }
  }

  const otherZone = enabledZones.find((z) => z.id === 'other');
  if (otherZone && otherZone.supported_countries.length === 0) {
    return otherZone;
  }

  return null;
}

// ---------- Orders ----------
export async function createOrderRecord(input: {
  customer_id: string | null;
  customer_email: string;
  customer_name: string;
  customer_phone: string;
  shipping_address: string;
  shipping_city: string;
  shipping_country: string;
  shipping_zone_id?: string;
  shipping_carrier?: string;
  internal_shipping_cost?: number | null;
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
  payment_provider?: string;
  order_source?: string;
}): Promise<Order> {
  try {
    const ts = nowIso();
    const orderNumber = `CR-${Date.now().toString().slice(-6)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const resolvedSource =
      (input.order_source || '').trim().toLowerCase() ||
      (input.payment_method === 'whatsapp' ? 'whatsapp' : 'website');

    const initialOrderStatus: OrderStatus =
      input.payment_method === 'whatsapp' || resolvedSource === 'whatsapp'
        ? 'awaiting_verification'
        : 'processing';

    const inserted = await db
      .insert(orders)
      .values({
        id: crypto.randomUUID(),
        orderNumber,
        customerId: input.customer_id,
        customerEmail: input.customer_email,
        customerName: input.customer_name,
        customerPhone: input.customer_phone,
        shippingAddress: input.shipping_address,
        shippingCity: input.shipping_city,
        shippingCountry: input.shipping_country,
        shippingZoneId: input.shipping_zone_id || '',
        shippingCarrier: input.shipping_carrier || '',
        trackingNumber: '',
        internalShippingCost:
          input.internal_shipping_cost !== undefined ? input.internal_shipping_cost : null,
        itemsJson: JSON.stringify(input.items),
        originalSubtotal:
          input.original_subtotal !== undefined ? input.original_subtotal : input.subtotal,
        discountTotal: Math.max(0, Number(input.discount_total || 0)),
        shippingFee: Math.max(0, Number(input.shipping_fee || 0)),
        freeShippingApplied:
          input.free_shipping_applied !== undefined ? Boolean(input.free_shipping_applied) : true,
        freeShippingLabel:
          input.free_shipping_applied === false ? '' : input.free_shipping_label || 'Free Shipping',
        subtotal: input.subtotal,
        total: input.total,
        currency: input.currency,
        paymentMethod: input.payment_method,
        paymentProvider: input.payment_provider || 'nardopay',
        orderSource: resolvedSource,
        paymentStatus: 'pending',
        orderStatus: initialOrderStatus,
        paytabsTranRef: null,
        nardopayLinkId: null,
        nardopayTranRef: null,
        failureReason: null,
        paidAt: null,
        createdAt: ts,
        updatedAt: ts,
      })
      .returning();

    return mapOrder(inserted[0], false);
  } catch (error) {
    console.error('Database insert failed in createOrderRecord:', error);
    throw new Error('Unable to create order record.', { cause: error });
  }
}

export async function getOrderById(id: string): Promise<Order | null> {
  try {
    const rows = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    return rows[0] ? mapOrder(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed in getOrderById:', error);
    throw new Error('Unable to load order details.', { cause: error });
  }
}

export async function getOrderByOrderNumber(orderNumber: string): Promise<Order | null> {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.orderNumber, orderNumber))
      .limit(1);
    return rows[0] ? mapOrder(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed in getOrderByOrderNumber:', error);
    throw new Error('Unable to load order details.', { cause: error });
  }
}

export async function getOrderByNardoPayLinkId(linkId: string): Promise<Order | null> {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.nardopayLinkId, linkId))
      .limit(1);
    return rows[0] ? mapOrder(rows[0]) : null;
  } catch (error) {
    console.error('Database query failed in getOrderByNardoPayLinkId:', error);
    throw new Error('Unable to load order details.', { cause: error });
  }
}

export async function listOrdersForOwner(): Promise<Order[]> {
  try {
    const rows = await db.select().from(orders).orderBy(desc(orders.createdAt));
    return rows.map((row) => mapOrder(row, true));
  } catch (error) {
    console.error('Database query failed in listOrdersForOwner:', error);
    throw new Error('Unable to load orders.', { cause: error });
  }
}

export async function listOrdersForCustomer(customerUid: string): Promise<Order[]> {
  try {
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.customerId, customerUid))
      .orderBy(desc(orders.createdAt));
    return rows.map((row) => mapOrder(row, false));
  } catch (error) {
    console.error('Database query failed in listOrdersForCustomer:', error);
    throw new Error('Unable to load order history.', { cause: error });
  }
}

export async function updateOrderPaymentAndStatus(
  id: string,
  patch: {
    payment_status?: PaymentStatus;
    order_status?: OrderStatus;
    paytabs_tran_ref?: string | null;
    nardopay_link_id?: string | null;
    nardopay_tran_ref?: string | null;
    shipping_carrier?: string;
    tracking_number?: string;
    internal_shipping_cost?: number | null;
    failure_reason?: string | null;
    paid_at?: string | null;
    items?: OrderItem[];
    original_subtotal?: number;
    discount_total?: number;
    shipping_fee?: number;
    free_shipping_applied?: boolean;
    free_shipping_label?: string;
    subtotal?: number;
    total?: number;
    currency?: string;
  },
  includeInternal = false
): Promise<Order | null> {
  try {
    const existingRows = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    const existingRow = existingRows[0];
    if (!existingRow) return null;
    const existing = mapOrder(existingRow, true);

    const updated = await db
      .update(orders)
      .set({
        paymentStatus: patch.payment_status ?? existing.payment_status,
        orderStatus: patch.order_status ?? existing.order_status,
        paytabsTranRef:
          patch.paytabs_tran_ref !== undefined ? patch.paytabs_tran_ref : existing.paytabs_tran_ref,
        nardopayLinkId:
          patch.nardopay_link_id !== undefined ? patch.nardopay_link_id : existing.nardopay_link_id,
        nardopayTranRef:
          patch.nardopay_tran_ref !== undefined ? patch.nardopay_tran_ref : existing.nardopay_tran_ref,
        shippingCarrier:
          patch.shipping_carrier !== undefined
            ? patch.shipping_carrier.trim()
            : existingRow.shippingCarrier,
        trackingNumber:
          patch.tracking_number !== undefined
            ? patch.tracking_number.trim()
            : existingRow.trackingNumber,
        internalShippingCost:
          patch.internal_shipping_cost !== undefined
            ? patch.internal_shipping_cost
            : existingRow.internalShippingCost,
        failureReason:
          patch.failure_reason !== undefined ? patch.failure_reason : existing.failure_reason,
        paidAt: patch.paid_at !== undefined ? patch.paid_at : existing.paid_at,
        itemsJson: patch.items !== undefined ? JSON.stringify(patch.items) : JSON.stringify(existing.items),
        originalSubtotal:
          patch.original_subtotal !== undefined
            ? patch.original_subtotal
            : existing.original_subtotal ?? existing.subtotal,
        discountTotal:
          patch.discount_total !== undefined
            ? patch.discount_total
            : existing.discount_total ?? 0,
        shippingFee:
          patch.shipping_fee !== undefined ? patch.shipping_fee : existing.shipping_fee ?? 0,
        freeShippingApplied:
          patch.free_shipping_applied !== undefined
            ? patch.free_shipping_applied
            : existing.free_shipping_applied !== false,
        freeShippingLabel:
          patch.free_shipping_label !== undefined
            ? patch.free_shipping_label
            : existing.free_shipping_label ?? 'Free Shipping',
        subtotal: patch.subtotal !== undefined ? patch.subtotal : existing.subtotal,
        total: patch.total !== undefined ? patch.total : existing.total,
        currency: patch.currency !== undefined ? patch.currency : existing.currency,
        updatedAt: nowIso(),
      })
      .where(eq(orders.id, id))
      .returning();

    return updated[0] ? mapOrder(updated[0], includeInternal) : null;
  } catch (error) {
    console.error('Database update failed in updateOrderPaymentAndStatus:', error);
    throw new Error('Unable to update order status.', { cause: error });
  }
}

export async function markOrderPaidFromVerifiedWebhook(
  id: string,
  opts: {
    nardopayTranRef: string;
    paidAt?: string;
  }
): Promise<{ updated: boolean; order: Order | null }> {
  try {
    const ts = opts.paidAt || nowIso();
    const updated = await db
      .update(orders)
      .set({
        paymentStatus: 'paid',
        orderStatus: 'confirmed',
        nardopayTranRef: opts.nardopayTranRef,
        paytabsTranRef: opts.nardopayTranRef,
        failureReason: null,
        paidAt: ts,
        updatedAt: ts,
      })
      .where(
        and(
          eq(orders.id, id),
          ne(orders.paymentStatus, 'paid'),
          ne(orders.paymentMethod, 'whatsapp')
        )
      )
      .returning();

    if (updated[0]) {
      return { updated: true, order: mapOrder(updated[0]) };
    }
    const existing = await getOrderById(id);
    return { updated: false, order: existing };
  } catch (error) {
    console.error('Database update failed in markOrderPaidFromVerifiedWebhook:', error);
    throw new Error('Unable to confirm verified payment.', { cause: error });
  }
}

export async function markOrderFailedFromVerifiedWebhook(
  id: string,
  opts: {
    nardopayTranRef?: string | null;
    failureReason: string;
  }
): Promise<{ updated: boolean; order: Order | null }> {
  try {
    const ts = nowIso();
    const updated = await db
      .update(orders)
      .set({
        paymentStatus: 'failed',
        orderStatus: 'cancelled',
        nardopayTranRef: opts.nardopayTranRef ?? undefined,
        paytabsTranRef: opts.nardopayTranRef ?? undefined,
        failureReason: opts.failureReason,
        updatedAt: ts,
      })
      .where(and(eq(orders.id, id), eq(orders.paymentStatus, 'pending')))
      .returning();

    if (updated[0]) {
      return { updated: true, order: mapOrder(updated[0]) };
    }
    const existing = await getOrderById(id);
    return { updated: false, order: existing };
  } catch (error) {
    console.error('Database update failed in markOrderFailedFromVerifiedWebhook:', error);
    throw new Error('Unable to mark failed payment.', { cause: error });
  }
}

export async function hasProcessedWebhookEvent(opts: {
  provider: string;
  deliveryId?: string;
  transactionId?: string;
  eventType?: string;
}): Promise<boolean> {
  try {
    const conditions = [];
    if (opts.deliveryId) {
      conditions.push(
        and(
          eq(paymentWebhookEvents.provider, opts.provider),
          eq(paymentWebhookEvents.deliveryId, opts.deliveryId)
        )
      );
    }
    if (opts.transactionId && opts.eventType) {
      conditions.push(
        and(
          eq(paymentWebhookEvents.provider, opts.provider),
          eq(paymentWebhookEvents.transactionId, opts.transactionId),
          eq(paymentWebhookEvents.eventType, opts.eventType)
        )
      );
    }
    if (conditions.length === 0) return false;

    const existing = await db
      .select({ id: paymentWebhookEvents.id })
      .from(paymentWebhookEvents)
      .where(conditions.length === 1 ? conditions[0] : or(...conditions))
      .limit(1);

    return existing.length > 0;
  } catch (error) {
    console.error('Database query failed in hasProcessedWebhookEvent:', error);
    throw new Error('Unable to verify webhook idempotency.', { cause: error });
  }
}

export async function recordWebhookEvent(input: {
  provider: string;
  deliveryId: string;
  eventType: string;
  transactionId: string;
  orderId: string;
  payloadHash: string;
  status: string;
}): Promise<boolean> {
  try {
    const inserted = await db
      .insert(paymentWebhookEvents)
      .values({
        id: crypto.randomUUID(),
        provider: input.provider,
        deliveryId: input.deliveryId || `tx:${input.transactionId}:${input.eventType}:${input.payloadHash.slice(0, 16)}`,
        eventType: input.eventType,
        transactionId: input.transactionId,
        orderId: input.orderId,
        payloadHash: input.payloadHash,
        status: input.status,
        createdAt: nowIso(),
      })
      .onConflictDoNothing()
      .returning({ id: paymentWebhookEvents.id });

    return inserted.length > 0;
  } catch (error) {
    console.error('Database insert failed in recordWebhookEvent:', error);
    throw new Error('Unable to record webhook event.', { cause: error });
  }
}

// ---------- Customer Wishlist ----------
export async function listWishlistProductIds(customerUid: string): Promise<string[]> {
  try {
    const rows = await db
      .select({ productId: wishlists.productId })
      .from(wishlists)
      .innerJoin(products, eq(wishlists.productId, products.id))
      .where(and(eq(wishlists.customerUid, customerUid), eq(products.published, true)))
      .orderBy(desc(wishlists.createdAt));
    return rows.map((r) => r.productId);
  } catch (error) {
    console.error('Database query failed in listWishlistProductIds:', error);
    throw new Error('Unable to load wishlist.', { cause: error });
  }
}

export async function listWishlistProducts(customerUid: string): Promise<Product[]> {
  try {
    const rows = await db
      .select({ product: products })
      .from(wishlists)
      .innerJoin(products, eq(wishlists.productId, products.id))
      .where(and(eq(wishlists.customerUid, customerUid), eq(products.published, true)))
      .orderBy(desc(wishlists.createdAt));
    return rows.map((r) => mapProduct(r.product));
  } catch (error) {
    console.error('Database query failed in listWishlistProducts:', error);
    throw new Error('Unable to load saved wishlist products.', { cause: error });
  }
}

export async function addProductToWishlist(
  customerUid: string,
  productId: string
): Promise<boolean> {
  try {
    const product = await getProductById(productId);
    if (!product || !product.published) {
      return false;
    }
    await db
      .insert(wishlists)
      .values({
        id: crypto.randomUUID(),
        customerUid,
        productId,
        createdAt: nowIso(),
      })
      .onConflictDoNothing();
    return true;
  } catch (error) {
    console.error('Database insert failed in addProductToWishlist:', error);
    throw new Error('Unable to save product to wishlist.', { cause: error });
  }
}

export async function removeProductFromWishlist(
  customerUid: string,
  productId: string
): Promise<void> {
  try {
    await db
      .delete(wishlists)
      .where(and(eq(wishlists.customerUid, customerUid), eq(wishlists.productId, productId)));
  } catch (error) {
    console.error('Database delete failed in removeProductFromWishlist:', error);
    throw new Error('Unable to remove product from wishlist.', { cause: error });
  }
}

// ---------- Server-Only VAPID Keys & Owner Push Subscriptions ----------
export interface StoredPushSubscription {
  id: string;
  ownerEmail: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel: string;
  userAgent: string;
  createdAt: string;
  updatedAt: string;
}

function cleanVapidValue(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim().replace(/^["']|["']$/g, '');
  if (trimmed.includes('-----BEGIN')) {
    return trimmed;
  }
  return trimmed.replace(/\s+/g, '').replace(/=+$/g, '');
}

function normalizeVapidPublicKey(raw: string | undefined): { key: string; error?: string } {
  const cleaned = cleanVapidValue(raw);
  if (!cleaned) return { key: '' };

  if (cleaned.includes('-----BEGIN')) {
    try {
      const pubKeyObj = crypto.createPublicKey(cleaned);
      const jwk = pubKeyObj.export({ format: 'jwk' }) as { kty?: string; crv?: string; x?: string; y?: string };
      if (jwk.kty === 'EC' && jwk.crv === 'P-256' && jwk.x && jwk.y) {
        const uncompressed = Buffer.concat([
          Buffer.from([0x04]),
          Buffer.from(jwk.x, 'base64url'),
          Buffer.from(jwk.y, 'base64url'),
        ]);
        if (uncompressed.length === 65) {
          return { key: uncompressed.toString('base64url') };
        }
      }
    } catch (err) {
      return {
        key: '',
        error: `Invalid PEM VAPID_PUBLIC_KEY: ${err instanceof Error ? err.message : 'parse failed'}`,
      };
    }
  }

  if (/^[0-9a-fA-F]{130}$/.test(cleaned)) {
    return { key: Buffer.from(cleaned, 'hex').toString('base64url') };
  }

  const normalizedB64Url = cleaned.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const buf = Buffer.from(normalizedB64Url, 'base64url');
  if (buf.length === 65 && buf[0] === 0x04) {
    return { key: buf.toString('base64url') };
  }

  // Attempt SPKI DER base64 decode
  try {
    const derObj = crypto.createPublicKey({ key: Buffer.from(normalizedB64Url, 'base64url'), format: 'der', type: 'spki' });
    const jwk = derObj.export({ format: 'jwk' }) as { kty?: string; crv?: string; x?: string; y?: string };
    if (jwk.kty === 'EC' && jwk.crv === 'P-256' && jwk.x && jwk.y) {
      const uncompressed = Buffer.concat([
        Buffer.from([0x04]),
        Buffer.from(jwk.x, 'base64url'),
        Buffer.from(jwk.y, 'base64url'),
      ]);
      if (uncompressed.length === 65) {
        return { key: uncompressed.toString('base64url') };
      }
    }
  } catch {
    // not SPKI DER
  }

  return {
    key: normalizedB64Url,
    error: `VAPID_PUBLIC_KEY decoded length is ${buf.length} bytes (expected 65-byte uncompressed P-256 point).`,
  };
}

function normalizeVapidPrivateKey(raw: string | undefined): { key: string; error?: string } {
  const cleaned = cleanVapidValue(raw);
  if (!cleaned) return { key: '' };

  if (cleaned.includes('-----BEGIN')) {
    try {
      const privKeyObj = crypto.createPrivateKey(cleaned);
      const jwk = privKeyObj.export({ format: 'jwk' }) as { kty?: string; crv?: string; d?: string };
      if (jwk.kty === 'EC' && jwk.crv === 'P-256' && jwk.d) {
        const privBuf = Buffer.from(jwk.d, 'base64url');
        if (privBuf.length === 32) {
          return { key: privBuf.toString('base64url') };
        }
      }
    } catch (err) {
      return {
        key: '',
        error: `Invalid PEM VAPID_PRIVATE_KEY: ${err instanceof Error ? err.message : 'parse failed'}`,
      };
    }
  }

  if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    return { key: Buffer.from(cleaned, 'hex').toString('base64url') };
  }

  const normalizedB64Url = cleaned.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  const buf = Buffer.from(normalizedB64Url, 'base64url');
  if (buf.length === 32) {
    return { key: buf.toString('base64url') };
  }

  // Attempt PKCS8 / SEC1 DER decode in case user pasted DER base64
  for (const type of ['pkcs8', 'sec1'] as const) {
    try {
      const derObj = crypto.createPrivateKey({
        key: Buffer.from(normalizedB64Url, 'base64url'),
        format: 'der',
        type,
      });
      const jwk = derObj.export({ format: 'jwk' }) as { kty?: string; crv?: string; d?: string };
      if (jwk.kty === 'EC' && jwk.crv === 'P-256' && jwk.d) {
        const privBuf = Buffer.from(jwk.d, 'base64url');
        if (privBuf.length === 32) {
          return { key: privBuf.toString('base64url') };
        }
      }
    } catch {
      // try next format
    }
  }

  if (buf.length === 65 && buf[0] === 0x04) {
    return {
      key: normalizedB64Url,
      error:
        'VAPID_PRIVATE_KEY decoded length is 65 bytes (expected 32 bytes) — this is an uncompressed P-256 public key rather than a 32-byte private key.',
    };
  }

  return {
    key: normalizedB64Url,
    error: `VAPID_PRIVATE_KEY decoded length is ${buf.length} bytes (expected 32 bytes / 43 base64url chars).`,
  };
}

function normalizeVapidSubject(rawSubject: string | undefined, ownerEmail: string): string {
  const cleaned = (rawSubject || '').trim().replace(/^["']|["']$/g, '');
  if (cleaned) {
    if (cleaned.startsWith('mailto:') || cleaned.startsWith('https://')) {
      return cleaned;
    }
    if (cleaned.includes('@') && !cleaned.includes('://')) {
      return `mailto:${cleaned}`;
    }
    return cleaned;
  }
  return ownerEmail ? `mailto:${ownerEmail}` : 'mailto:owner@crescent.studio';
}

export function verifyVapidKeypair(
  publicKey: string,
  privateKey: string
): { valid: boolean; reason?: string } {
  if (!publicKey || !privateKey) {
    return { valid: false, reason: 'VAPID public or private key is missing.' };
  }
  try {
    const pubBuf = Buffer.from(publicKey, 'base64url');
    const privBuf = Buffer.from(privateKey, 'base64url');
    if (pubBuf.length !== 65) {
      return {
        valid: false,
        reason: `VAPID_PUBLIC_KEY decoded length is ${pubBuf.length} bytes (expected 65 bytes).`,
      };
    }
    if (privBuf.length !== 32) {
      return {
        valid: false,
        reason: `VAPID_PRIVATE_KEY decoded length is ${privBuf.length} bytes (expected 32 bytes).`,
      };
    }
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(privBuf);
    const derivedPub = ecdh.getPublicKey();
    if (!pubBuf.equals(derivedPub)) {
      return {
        valid: false,
        reason: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY do not belong to the same P-256 keypair.',
      };
    }
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      reason: err instanceof Error ? err.message : 'Unable to decode VAPID keys.',
    };
  }
}

let loggedEnvFallbackWarning = false;

export async function getOrCreateVapidKeys(): Promise<{
  publicKey: string;
  privateKey: string;
  subject: string;
  source: 'env' | 'database' | 'database-fallback';
  envStatus: 'valid' | 'unset' | 'invalid';
  envError: string | null;
}> {
  const rawEnvPublic = cleanVapidValue(process.env.VAPID_PUBLIC_KEY);
  const rawEnvPrivate = cleanVapidValue(process.env.VAPID_PRIVATE_KEY);
  const ownerEmail = await getOwnerEmail();
  const subject = normalizeVapidSubject(process.env.VAPID_SUBJECT, ownerEmail);

  let envStatus: 'valid' | 'unset' | 'invalid' = 'unset';
  let envError: string | null = null;

  if (rawEnvPublic || rawEnvPrivate) {
    if (!rawEnvPublic || !rawEnvPrivate) {
      envStatus = 'invalid';
      envError =
        'Both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY environment variables must be set together.';
    } else {
      const pubNorm = normalizeVapidPublicKey(rawEnvPublic);
      const privNorm = normalizeVapidPrivateKey(rawEnvPrivate);
      if (pubNorm.error) {
        envStatus = 'invalid';
        envError = pubNorm.error;
      } else if (privNorm.error) {
        envStatus = 'invalid';
        envError = privNorm.error;
      } else {
        const check = verifyVapidKeypair(pubNorm.key, privNorm.key);
        if (check.valid) {
          return {
            publicKey: pubNorm.key,
            privateKey: privNorm.key,
            subject,
            source: 'env',
            envStatus: 'valid',
            envError: null,
          };
        }
        envStatus = 'invalid';
        envError = check.reason || 'Environment VAPID keys do not form a matching P-256 pair.';
      }
    }

    if (!loggedEnvFallbackWarning) {
      loggedEnvFallbackWarning = true;
      console.warn(
        `[VAPID] Environment key issue (${envError}). Falling back to verified database VAPID keypair.`
      );
    }
  }

  await getStoreSettings();
  const rows = await db
    .select({
      vapidPublicKey: storeSettings.vapidPublicKey,
      vapidPrivateKey: storeSettings.vapidPrivateKey,
    })
    .from(storeSettings)
    .where(eq(storeSettings.id, 'default'))
    .limit(1);

  const dbPubNorm = normalizeVapidPublicKey(rows[0]?.vapidPublicKey);
  const dbPrivNorm = normalizeVapidPrivateKey(rows[0]?.vapidPrivateKey);

  if (
    dbPubNorm.key &&
    dbPrivNorm.key &&
    !dbPubNorm.error &&
    !dbPrivNorm.error &&
    verifyVapidKeypair(dbPubNorm.key, dbPrivNorm.key).valid
  ) {
    return {
      publicKey: dbPubNorm.key,
      privateKey: dbPrivNorm.key,
      subject,
      source: envStatus === 'invalid' ? 'database-fallback' : 'database',
      envStatus,
      envError,
    };
  }

  const generated = webpush.generateVAPIDKeys();
  await db
    .update(storeSettings)
    .set({
      vapidPublicKey: generated.publicKey,
      vapidPrivateKey: generated.privateKey,
      updatedAt: nowIso(),
    })
    .where(eq(storeSettings.id, 'default'));

  return {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
    source: envStatus === 'invalid' ? 'database-fallback' : 'database',
    envStatus,
    envError,
  };
}

export async function getPushDiagnostics(ownerEmail?: string): Promise<{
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
}> {
  const envPublicKeySet = Boolean(cleanVapidValue(process.env.VAPID_PUBLIC_KEY));
  const envPrivateKeySet = Boolean(cleanVapidValue(process.env.VAPID_PRIVATE_KEY));
  const envSubjectSet = Boolean((process.env.VAPID_SUBJECT || '').trim());
  let subs = await listPushSubscriptions(ownerEmail || undefined);
  if (subs.length === 0) {
    subs = await listPushSubscriptions();
  }

  try {
    const keys = await getOrCreateVapidKeys();
    const check = verifyVapidKeypair(keys.publicKey, keys.privateKey);
    const subjectValid =
      keys.subject.startsWith('mailto:') || keys.subject.startsWith('https://');
    return {
      envPublicKeySet,
      envPrivateKeySet,
      envSubjectSet,
      envStatus: keys.envStatus,
      envError: keys.envError,
      keySource: keys.source,
      vapidSubject: keys.subject,
      vapidKeysMatch: check.valid && subjectValid,
      publicKeyPrefix: keys.publicKey.slice(0, 16),
      error: !check.valid
        ? check.reason || 'VAPID key mismatch'
        : !subjectValid
          ? `VAPID_SUBJECT must start with mailto: or https:// (got "${keys.subject}")`
          : null,
      subscriptionCount: subs.length,
    };
  } catch (err) {
    return {
      envPublicKeySet,
      envPrivateKeySet,
      envSubjectSet,
      envStatus: envPublicKeySet || envPrivateKeySet ? 'invalid' : 'unset',
      envError: err instanceof Error ? err.message : 'Unable to load VAPID configuration.',
      keySource: 'error',
      vapidSubject: (process.env.VAPID_SUBJECT || '').trim() || '(unset)',
      vapidKeysMatch: false,
      publicKeyPrefix: '',
      error: err instanceof Error ? err.message : 'Unable to load VAPID configuration.',
      subscriptionCount: subs.length,
    };
  }
}

export async function listPushSubscriptions(ownerEmail?: string): Promise<StoredPushSubscription[]> {
  try {
    const cleanEmail = ownerEmail ? normalizeOwnerEmail(ownerEmail) : '';
    const rows = cleanEmail
      ? await db
          .select()
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.ownerEmail, cleanEmail))
          .orderBy(desc(pushSubscriptions.updatedAt))
      : await db.select().from(pushSubscriptions).orderBy(desc(pushSubscriptions.updatedAt));

    return rows;
  } catch (error) {
    console.error('Database query failed in listPushSubscriptions:', error);
    throw new Error('Unable to load push subscriptions.', { cause: error });
  }
}

export async function upsertPushSubscription(input: {
  ownerEmail: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  deviceLabel?: string;
  userAgent?: string;
}): Promise<StoredPushSubscription> {
  const cleanEmail = normalizeOwnerEmail(input.ownerEmail);
  const ts = nowIso();
  try {
    const existing = await db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, input.endpoint))
      .limit(1);

    if (existing[0]) {
      const updated = await db
        .update(pushSubscriptions)
        .set({
          ownerEmail: cleanEmail,
          p256dh: input.p256dh,
          auth: input.auth,
          deviceLabel: (input.deviceLabel || existing[0].deviceLabel || '').trim().slice(0, 80),
          userAgent: (input.userAgent || existing[0].userAgent || '').trim().slice(0, 240),
          updatedAt: ts,
        })
        .where(eq(pushSubscriptions.id, existing[0].id))
        .returning();
      return updated[0];
    }

    const inserted = await db
      .insert(pushSubscriptions)
      .values({
        id: crypto.randomUUID(),
        ownerEmail: cleanEmail,
        endpoint: input.endpoint,
        p256dh: input.p256dh,
        auth: input.auth,
        deviceLabel: (input.deviceLabel || '').trim().slice(0, 80),
        userAgent: (input.userAgent || '').trim().slice(0, 240),
        createdAt: ts,
        updatedAt: ts,
      })
      .returning();

    return inserted[0];
  } catch (error) {
    console.error('Database upsert failed in upsertPushSubscription:', error);
    throw new Error('Unable to save push subscription.', { cause: error });
  }
}

export async function deletePushSubscriptionByEndpoint(endpoint: string): Promise<void> {
  try {
    await db.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
  } catch (error) {
    console.error('Database delete failed in deletePushSubscriptionByEndpoint:', error);
  }
}

export async function deletePushSubscriptionById(id: string, ownerEmail: string): Promise<void> {
  try {
    await db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.id, id),
          eq(pushSubscriptions.ownerEmail, normalizeOwnerEmail(ownerEmail))
        )
      );
  } catch (error) {
    console.error('Database delete failed in deletePushSubscriptionById:', error);
    throw new Error('Unable to remove push subscription.', { cause: error });
  }
}

// ---------- Category Visibility Control ----------
export function normalizeCategoryIdentity(raw: string): { slug: string; name: string } {
  const trimmed = String(raw || '').trim();
  const preset = findCollectionPreset(trimmed);
  if (preset) {
    return { slug: preset.slug, name: preset.name };
  }
  const slug = slugifyCollection(trimmed) || 'apparel';
  const name = trimmed || 'Apparel';
  return { slug, name };
}

export async function listHiddenCategorySlugs(): Promise<string[]> {
  try {
    const rows = await db
      .select({ slug: categoryVisibility.slug })
      .from(categoryVisibility)
      .where(eq(categoryVisibility.visible, false));

    const slugs = new Set<string>();
    for (const row of rows) {
      const normalized = normalizeCategoryIdentity(row.slug).slug;
      if (normalized) {
        slugs.add(normalized);
      }
    }
    return Array.from(slugs);
  } catch (error) {
    console.error('Database query failed in listHiddenCategorySlugs:', error);
    throw new Error('Unable to load hidden category settings.', { cause: error });
  }
}

export async function listAdminCategories(): Promise<AdminCategorySummary[]> {
  try {
    const [visRows, productRows] = await Promise.all([
      db.select().from(categoryVisibility),
      db
        .select({
          category: products.category,
          published: products.published,
        })
        .from(products),
    ]);

    const map = new Map<string, AdminCategorySummary>();

    for (const preset of COLLECTION_SEO_CATALOG) {
      map.set(preset.slug, {
        slug: preset.slug,
        name: preset.name,
        visible: true,
        product_count: 0,
        published_count: 0,
        updated_at: '',
      });
    }

    for (const row of visRows) {
      const { slug, name } = normalizeCategoryIdentity(row.slug || row.name);
      const existing = map.get(slug);
      map.set(slug, {
        slug,
        name: existing?.name || row.name || name,
        visible: Boolean(row.visible),
        product_count: existing?.product_count || 0,
        published_count: existing?.published_count || 0,
        updated_at: row.updatedAt || existing?.updated_at || '',
      });
    }

    for (const prod of productRows) {
      const { slug, name } = normalizeCategoryIdentity(prod.category || 'Apparel');
      const existing = map.get(slug);
      if (existing) {
        existing.product_count += 1;
        if (prod.published) {
          existing.published_count += 1;
        }
      } else {
        map.set(slug, {
          slug,
          name,
          visible: true,
          product_count: 1,
          published_count: prod.published ? 1 : 0,
          updated_at: '',
        });
      }
    }

    return Array.from(map.values());
  } catch (error) {
    console.error('Database query failed in listAdminCategories:', error);
    throw new Error('Unable to load categories.', { cause: error });
  }
}

export async function setCategoryVisibility(
  slugOrName: string,
  visible: boolean,
  displayName?: string
): Promise<{ category: AdminCategorySummary; categories: AdminCategorySummary[] }> {
  const identity = normalizeCategoryIdentity(slugOrName);
  const resolvedName =
    findCollectionPreset(identity.slug)?.name ||
    (displayName && displayName.trim()) ||
    identity.name;
  const ts = nowIso();

  try {
    const existing = await db
      .select()
      .from(categoryVisibility)
      .where(eq(categoryVisibility.slug, identity.slug))
      .limit(1);

    if (existing[0]) {
      await db
        .update(categoryVisibility)
        .set({
          name: resolvedName,
          visible: Boolean(visible),
          updatedAt: ts,
        })
        .where(eq(categoryVisibility.slug, identity.slug));
    } else {
      await db.insert(categoryVisibility).values({
        slug: identity.slug,
        name: resolvedName,
        visible: Boolean(visible),
        updatedAt: ts,
      });
    }

    const categories = await listAdminCategories();
    const category = categories.find((c) => c.slug === identity.slug) || {
      slug: identity.slug,
      name: resolvedName,
      visible: Boolean(visible),
      product_count: 0,
      published_count: 0,
      updated_at: ts,
    };

    return { category, categories };
  } catch (error) {
    console.error('Database upsert failed in setCategoryVisibility:', error);
    throw new Error('Unable to update category visibility.', { cause: error });
  }
}

// ---------- Scheduled Early Access Email Delivery ----------
function mapEarlyAccessCustomer(row: typeof earlyAccessCustomers.$inferSelect): EarlyAccessCustomer {
  const status = row.deliveryStatus;
  const normalizedStatus: EarlyAccessCustomer['delivery_status'] =
    status === 'sent' || status === 'sending' || status === 'failed' ? status : 'pending';
  return {
    id: row.id,
    email: row.email,
    firestore_doc_id: row.firestoreDocId,
    source: row.source,
    eligible: Boolean(row.eligible),
    delivery_status: normalizedStatus,
    delivery_attempts: Number(row.deliveryAttempts || 0),
    last_attempt_at: row.lastAttemptAt || '',
    sent_at: row.sentAt || '',
    sent_launch_iso: row.sentLaunchIso || '',
    email_provider: row.emailProvider || '',
    message_id: row.messageId || '',
    delivery_error: row.deliveryError || '',
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export async function registerEarlyAccessEmailCustomer(
  rawEmail: string,
  firestoreDocId?: string
): Promise<{ created: boolean; customer: EarlyAccessCustomer }> {
  const cleanEmail = rawEmail.trim().toLowerCase();
  const id = crypto.createHash('sha256').update(cleanEmail, 'utf8').digest('hex');
  const docId =
    firestoreDocId && /^[a-f0-9]{64}$/.test(firestoreDocId) ? firestoreDocId : id;
  const ts = nowIso();

  try {
    const inserted = await db
      .insert(earlyAccessCustomers)
      .values({
        id,
        email: cleanEmail,
        firestoreDocId: docId,
        source: 'Early Access',
        eligible: true,
        deliveryStatus: 'pending',
        deliveryAttempts: 0,
        lastAttemptAt: '',
        sentAt: '',
        sentLaunchIso: '',
        emailProvider: '',
        messageId: '',
        deliveryError: '',
        createdAt: ts,
        updatedAt: ts,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) {
      return { created: true, customer: mapEarlyAccessCustomer(inserted[0]) };
    }

    const existing = await db
      .select()
      .from(earlyAccessCustomers)
      .where(eq(earlyAccessCustomers.email, cleanEmail))
      .limit(1);

    if (!existing[0]) {
      throw new Error('Early Access customer record conflict.');
    }
    return { created: false, customer: mapEarlyAccessCustomer(existing[0]) };
  } catch (error) {
    console.error('Database write failed in registerEarlyAccessEmailCustomer:', error);
    throw new Error('Unable to register customer for Early Access delivery.', { cause: error });
  }
}

export async function listEarlyAccessEmailCustomers(): Promise<EarlyAccessCustomer[]> {
  try {
    const rows = await db
      .select()
      .from(earlyAccessCustomers)
      .orderBy(desc(earlyAccessCustomers.createdAt));
    return rows.map(mapEarlyAccessCustomer);
  } catch (error) {
    console.error('Database query failed in listEarlyAccessEmailCustomers:', error);
    throw new Error('Unable to load Early Access customers.', { cause: error });
  }
}

export async function claimPendingEarlyAccessCustomers(limit = 25): Promise<EarlyAccessCustomer[]> {
  const ts = nowIso();
  const staleCutoff = new Date(Date.now() - 2 * 60_000).toISOString();

  try {
    // Recover stale sending locks only when sent_at is still empty (crashed mid-send)
    await db
      .update(earlyAccessCustomers)
      .set({ deliveryStatus: 'pending', updatedAt: ts })
      .where(
        and(
          eq(earlyAccessCustomers.deliveryStatus, 'sending'),
          eq(earlyAccessCustomers.sentAt, ''),
          lt(earlyAccessCustomers.lastAttemptAt, staleCutoff)
        )
      );

    const candidates = await db
      .select({ id: earlyAccessCustomers.id })
      .from(earlyAccessCustomers)
      .where(
        and(
          eq(earlyAccessCustomers.eligible, true),
          eq(earlyAccessCustomers.sentAt, ''),
          or(
            eq(earlyAccessCustomers.deliveryStatus, 'pending'),
            and(
              eq(earlyAccessCustomers.deliveryStatus, 'failed'),
              lt(earlyAccessCustomers.deliveryAttempts, 3)
            )
          )
        )
      )
      .orderBy(asc(earlyAccessCustomers.createdAt))
      .limit(Math.max(1, Math.min(100, limit)));

    if (candidates.length === 0) return [];

    const candidateIds = candidates.map((c) => c.id);
    const claimed = await db
      .update(earlyAccessCustomers)
      .set({
        deliveryStatus: 'sending',
        deliveryAttempts: sql`${earlyAccessCustomers.deliveryAttempts} + 1`,
        lastAttemptAt: ts,
        updatedAt: ts,
      })
      .where(
        and(
          inArray(earlyAccessCustomers.id, candidateIds),
          eq(earlyAccessCustomers.eligible, true),
          eq(earlyAccessCustomers.sentAt, ''),
          or(
            eq(earlyAccessCustomers.deliveryStatus, 'pending'),
            and(
              eq(earlyAccessCustomers.deliveryStatus, 'failed'),
              lt(earlyAccessCustomers.deliveryAttempts, 3)
            )
          )
        )
      )
      .returning();

    return claimed.map(mapEarlyAccessCustomer);
  } catch (error) {
    console.error('Database claim failed in claimPendingEarlyAccessCustomers:', error);
    throw new Error('Unable to claim pending Early Access deliveries.', { cause: error });
  }
}

export async function claimSingleEarlyAccessCustomerForDelivery(
  id: string,
  allowRetryFailed = false
): Promise<EarlyAccessCustomer | null> {
  const ts = nowIso();
  try {
    const statusCondition = allowRetryFailed
      ? or(
          eq(earlyAccessCustomers.deliveryStatus, 'pending'),
          eq(earlyAccessCustomers.deliveryStatus, 'failed')
        )
      : eq(earlyAccessCustomers.deliveryStatus, 'pending');

    const claimed = await db
      .update(earlyAccessCustomers)
      .set({
        deliveryStatus: 'sending',
        deliveryAttempts: sql`${earlyAccessCustomers.deliveryAttempts} + 1`,
        lastAttemptAt: ts,
        updatedAt: ts,
      })
      .where(
        and(
          eq(earlyAccessCustomers.id, id),
          eq(earlyAccessCustomers.eligible, true),
          eq(earlyAccessCustomers.sentAt, ''),
          statusCondition
        )
      )
      .returning();

    return claimed[0] ? mapEarlyAccessCustomer(claimed[0]) : null;
  } catch (error) {
    console.error('Database claim failed in claimSingleEarlyAccessCustomerForDelivery:', error);
    return null;
  }
}

export async function markEarlyAccessCustomerSent(
  id: string,
  meta: { launchIso: string; provider: string; messageId?: string }
): Promise<EarlyAccessCustomer | null> {
  const ts = nowIso();
  try {
    const updated = await db
      .update(earlyAccessCustomers)
      .set({
        deliveryStatus: 'sent',
        sentAt: ts,
        sentLaunchIso: meta.launchIso || '',
        emailProvider: meta.provider || '',
        messageId: meta.messageId || '',
        deliveryError: '',
        updatedAt: ts,
      })
      .where(eq(earlyAccessCustomers.id, id))
      .returning();
    return updated[0] ? mapEarlyAccessCustomer(updated[0]) : null;
  } catch (error) {
    console.error('Database update failed in markEarlyAccessCustomerSent:', error);
    return null;
  }
}

export async function markEarlyAccessCustomerFailed(
  id: string,
  errorMessage: string
): Promise<EarlyAccessCustomer | null> {
  const ts = nowIso();
  try {
    const updated = await db
      .update(earlyAccessCustomers)
      .set({
        deliveryStatus: 'failed',
        deliveryError: errorMessage.trim().slice(0, 300),
        updatedAt: ts,
      })
      .where(and(eq(earlyAccessCustomers.id, id), eq(earlyAccessCustomers.sentAt, '')))
      .returning();
    return updated[0] ? mapEarlyAccessCustomer(updated[0]) : null;
  } catch (error) {
    console.error('Database update failed in markEarlyAccessCustomerFailed:', error);
    return null;
  }
}

export async function deleteEarlyAccessEmailCustomer(id: string): Promise<void> {
  try {
    await db.delete(earlyAccessCustomers).where(eq(earlyAccessCustomers.id, id));
  } catch (error) {
    console.error('Database delete failed in deleteEarlyAccessEmailCustomer:', error);
    throw new Error('Unable to remove Early Access customer.', { cause: error });
  }
}

export async function updateSchedulerStatus(runAt: string, errorMsg: string): Promise<void> {
  try {
    await db
      .update(storeSettings)
      .set({
        lastSchedulerRunAt: runAt,
        lastSchedulerError: errorMsg.trim().slice(0, 300),
      })
      .where(eq(storeSettings.id, 'default'));
  } catch (error) {
    console.error('Failed to update scheduler status:', error);
  }
}


