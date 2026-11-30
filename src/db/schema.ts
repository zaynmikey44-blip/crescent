import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  fullName: text('full_name').notNull().default(''),
  phone: text('phone').notNull().default(''),
  addressLine: text('address_line').notNull().default(''),
  city: text('city').notNull().default(''),
  country: text('country').notNull().default('Morocco'),
  createdAt: timestamp('created_at', { mode: 'string' }).defaultNow().notNull(),
});

export const storeSettings = pgTable('store_settings', {
  id: text('id').primaryKey(),
  earlyAccessEnabled: boolean('early_access_enabled').notNull().default(false),
  showCountdown: boolean('show_countdown').notNull().default(true),
  showStorePasswordBox: boolean('show_store_password_box').notNull().default(true),
  showStayUpdatedSection: boolean('show_stay_updated_section').notNull().default(true),
  launchDateIso: text('launch_date_iso').notNull().default('2027-05-12T00:00:00'),
  launchTimezone: text('launch_timezone').notNull().default('Africa/Casablanca'),
  storeVisible: boolean('store_visible').notNull().default(true),
  allowPrelaunchPreview: boolean('allow_prelaunch_preview').notNull().default(true),
  storePasswordEnabled: boolean('store_password_enabled').notNull().default(false),
  storePasswordHash: text('store_password_hash').notNull().default(''),
  storePasswordEncrypted: text('store_password_encrypted').notNull().default(''),
  earlyAccessCipherKey: text('early_access_cipher_key').notNull().default(''),
  passwordDeliveryOffsetMinutes: integer('password_delivery_offset_minutes').notNull().default(60),
  autoPasswordDeliveryEnabled: boolean('auto_password_delivery_enabled').notNull().default(true),
  lastSchedulerRunAt: text('last_scheduler_run_at').notNull().default(''),
  lastSchedulerError: text('last_scheduler_error').notNull().default(''),
  adminEmail: text('admin_email').notNull().default(''),
  adminPasswordHash: text('admin_password_hash').notNull().default(''),
  currency: text('currency').notNull().default('MAD'),
  brandTagline: text('brand_tagline').notNull().default('Deconstructed Street Armor. Born in Casablanca.'),
  announcementText: text('announcement_text').notNull().default(''),
  paypalEnabled: boolean('paypal_enabled').notNull().default(false),
  paypalHandle: text('paypal_handle').notNull().default(''),
  bankTransferEnabled: boolean('bank_transfer_enabled').notNull().default(false),
  bankName: text('bank_name').notNull().default(''),
  bankAccountHolder: text('bank_account_holder').notNull().default(''),
  bankRib: text('bank_rib').notNull().default(''),
  bankIban: text('bank_iban').notNull().default(''),
  codEnabled: boolean('cod_enabled').notNull().default(true),
  whatsappOrderingEnabled: boolean('whatsapp_ordering_enabled').notNull().default(true),
  whatsappNumber: text('whatsapp_number').notNull().default(''),
  siteTitle: text('site_title').notNull().default('CRESCENT | Moroccan Streetwear Brand'),
  siteDescription: text('site_description')
    .notNull()
    .default(
      'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.'
    ),
  ogImageUrl: text('og_image_url').notNull().default('/og-crescent.png'),
  headerLocationLabel: text('header_location_label').notNull().default('CRESCENT · Casablanca'),
  homepageCtaLabel: text('homepage_cta_label').notNull().default('ENTER'),
  footerAboutText: text('footer_about_text')
    .notNull()
    .default(
      'Independent Casablanca streetwear house. Reconstructed distressed denim, woodland camo underlays, weathered Moroccan archive jerseys, and calligraphic chrome graphics built in limited batches.'
    ),
  instagramHandle: text('instagram_handle').notNull().default('@crescentclub12'),
  instagramUrl: text('instagram_url')
    .notNull()
    .default('https://www.instagram.com/crescentclub12/'),
  earlyAccessBadge: text('early_access_badge').notNull().default('Private Access'),
  earlyAccessHeading: text('early_access_heading').notNull().default('Early Access Locked'),
  earlyAccessMessage: text('early_access_message').notNull().default(''),
  earlyAccessCtaLabel: text('early_access_cta_label').notNull().default('Notify Me'),
  freeShippingEnabled: boolean('free_shipping_enabled').notNull().default(true),
  freeShippingLabel: text('free_shipping_label').notNull().default('Free Shipping'),
  shippingFee: doublePrecision('shipping_fee').notNull().default(0),
  vapidPublicKey: text('vapid_public_key').notNull().default(''),
  vapidPrivateKey: text('vapid_private_key').notNull().default(''),
  updatedAt: text('updated_at').notNull(),
});

export const products = pgTable('products', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default('Apparel'),
  price: doublePrecision('price').notNull(),
  compareAtPrice: doublePrecision('compare_at_price'),
  showCompareAtPrice: boolean('show_compare_at_price').notNull().default(false),
  currency: text('currency').notNull().default('MAD'),
  frontImageUrl: text('front_image_url').notNull().default(''),
  backImageUrl: text('back_image_url').notNull().default(''),
  sizesJson: text('sizes_json').notNull().default('["S","M","L","XL"]'),
  sizeGuideJson: text('size_guide_json').notNull().default('[]'),
  published: boolean('published').notNull().default(false),
  soldOut: boolean('sold_out').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const earlyAccessSubscribers = pgTable('early_access_subscribers', {
  id: text('id').primaryKey(),
  countryCode: text('country_code').notNull().default('+212'),
  phoneNumber: text('phone_number').notNull(),
  fullPhone: text('full_phone').notNull().unique(),
  createdAt: text('created_at').notNull(),
});

export const earlyAccessCustomers = pgTable('early_access_customers', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  firestoreDocId: text('firestore_doc_id').notNull(),
  source: text('source').notNull().default('Early Access'),
  eligible: boolean('eligible').notNull().default(true),
  deliveryStatus: text('delivery_status').notNull().default('pending'),
  deliveryAttempts: integer('delivery_attempts').notNull().default(0),
  lastAttemptAt: text('last_attempt_at').notNull().default(''),
  sentAt: text('sent_at').notNull().default(''),
  sentLaunchIso: text('sent_launch_iso').notNull().default(''),
  emailProvider: text('email_provider').notNull().default(''),
  messageId: text('message_id').notNull().default(''),
  deliveryError: text('delivery_error').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const orders = pgTable('orders', {
  id: text('id').primaryKey(),
  orderNumber: text('order_number').notNull().unique(),
  customerId: text('customer_id'),
  customerEmail: text('customer_email').notNull(),
  customerName: text('customer_name').notNull(),
  customerPhone: text('customer_phone').notNull(),
  shippingAddress: text('shipping_address').notNull(),
  shippingCity: text('shipping_city').notNull(),
  shippingCountry: text('shipping_country').notNull().default('Morocco'),
  itemsJson: text('items_json').notNull(),
  originalSubtotal: doublePrecision('original_subtotal'),
  discountTotal: doublePrecision('discount_total').notNull().default(0),
  shippingFee: doublePrecision('shipping_fee').notNull().default(0),
  freeShippingApplied: boolean('free_shipping_applied').notNull().default(true),
  freeShippingLabel: text('free_shipping_label').notNull().default('Free Shipping'),
  subtotal: doublePrecision('subtotal').notNull(),
  total: doublePrecision('total').notNull(),
  currency: text('currency').notNull().default('MAD'),
  paymentMethod: text('payment_method').notNull().default('nardopay'),
  paymentProvider: text('payment_provider').notNull().default('nardopay'),
  orderSource: text('order_source').notNull().default('website'),
  paymentStatus: text('payment_status').notNull().default('pending'),
  orderStatus: text('order_status').notNull().default('processing'),
  paytabsTranRef: text('paytabs_tran_ref'),
  nardopayLinkId: text('nardopay_link_id'),
  nardopayTranRef: text('nardopay_tran_ref'),
  shippingZoneId: text('shipping_zone_id').notNull().default(''),
  shippingCarrier: text('shipping_carrier').notNull().default(''),
  trackingNumber: text('tracking_number').notNull().default(''),
  internalShippingCost: doublePrecision('internal_shipping_cost'),
  failureReason: text('failure_reason'),
  paidAt: text('paid_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull().default('nardopay'),
    deliveryId: text('delivery_id').notNull(),
    eventType: text('event_type').notNull(),
    transactionId: text('transaction_id').notNull().default(''),
    orderId: text('order_id').notNull().default(''),
    payloadHash: text('payload_hash').notNull(),
    status: text('status').notNull().default('processed'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('webhook_events_provider_delivery_idx').on(table.provider, table.deliveryId),
  ]
);

export const uploadedMedia = pgTable('uploaded_media', {
  id: text('id').primaryKey(),
  mimeType: text('mime_type').notNull(),
  dataBase64: text('data_base64').notNull(),
  createdAt: text('created_at').notNull(),
});

export const wishlists = pgTable(
  'wishlists',
  {
    id: text('id').primaryKey(),
    customerUid: text('customer_uid').notNull(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('wishlists_customer_product_idx').on(table.customerUid, table.productId),
  ]
);

export const shippingZones = pgTable('shipping_zones', {
  id: text('id').primaryKey(),
  countryName: text('country_name').notNull(),
  regionGroup: text('region_group').notNull().default('International'),
  enabled: boolean('enabled').notNull().default(false),
  internalCost: doublePrecision('internal_cost'),
  costCurrency: text('cost_currency').notNull().default('MAD'),
  carrierName: text('carrier_name').notNull().default(''),
  deliveryEstimate: text('delivery_estimate').notNull().default(''),
  dutiesIncluded: boolean('duties_included').notNull().default(false),
  supportedCountries: text('supported_countries').notNull().default(''),
  notes: text('notes').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: text('id').primaryKey(),
  ownerEmail: text('owner_email').notNull(),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  deviceLabel: text('device_label').notNull().default(''),
  userAgent: text('user_agent').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const categoryVisibility = pgTable('category_visibility', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  visible: boolean('visible').notNull().default(true),
  updatedAt: text('updated_at').notNull(),
});
