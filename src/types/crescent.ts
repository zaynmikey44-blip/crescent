export type CurrencyCode = 'MAD' | 'USD' | 'EUR';

export interface SizeGuideRow {
  size: string;
  chest: string;
  length: string;
  shoulder: string;
  sleeve: string;
}

export interface WaitlistEntry {
  id: string;
  email: string;
  source: string;
  status: string;
  created_at: string;
}

export interface Product {
  id: string;
  name: string;
  slug: string;
  description: string;
  category: string;
  price: number;
  compare_at_price?: number | null;
  show_compare_at_price?: boolean;
  currency: string;
  front_image_url: string;
  back_image_url: string;
  sizes: string[];
  size_guide?: SizeGuideRow[];
  published: boolean;
  sold_out: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface CartItem {
  productId: string;
  name: string;
  price: number;
  currency: string;
  size: string;
  quantity: number;
  front_image_url: string;
}

export interface OrderItem {
  productId: string;
  name: string;
  price: number;
  original_price?: number | null;
  discount_percent?: number;
  line_total?: number;
  size: string;
  quantity: number;
  front_image_url: string;
}

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';
export type OrderStatus =
  | 'awaiting_verification'
  | 'processing'
  | 'confirmed'
  | 'declined'
  | 'shipped'
  | 'delivered'
  | 'cancelled';
export type PaymentMethod = 'nardopay' | 'whatsapp' | 'stripe' | 'card_paytabs' | 'bank_transfer' | 'cod';
export type OrderSource = 'website' | 'whatsapp' | 'instagram' | 'pop_up' | 'manual' | string;

export interface PaymentCapabilities {
  nardopayConfigured: boolean;
  webhookConfigured: boolean;
  whatsappOrderingConfigured?: boolean;
  emailConfigured?: boolean;
  emailProvider?: 'resend' | 'smtp' | null;
}

export interface PublicShippingZone {
  id: string;
  country_name: string;
  region_group: string;
  carrier_name: string;
  delivery_estimate: string;
  duties_included: boolean;
  supported_countries: string[];
}

export interface AdminShippingZone extends PublicShippingZone {
  enabled: boolean;
  internal_cost: number | null;
  cost_currency: string;
  notes: string;
  sort_order: number;
  updated_at: string;
}

export interface Order {
  id: string;
  order_number: string;
  customer_id: string | null;
  customer_email: string;
  customer_name: string;
  customer_phone: string;
  shipping_address: string;
  shipping_city: string;
  shipping_country: string;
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
  order_source: OrderSource;
  payment_status: PaymentStatus;
  order_status: OrderStatus;
  paytabs_tran_ref: string | null;
  nardopay_link_id: string | null;
  nardopay_tran_ref: string | null;
  shipping_zone_id?: string;
  shipping_carrier?: string;
  tracking_number?: string;
  internal_shipping_cost?: number | null;
  failure_reason: string | null;
  paid_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EarlyAccessSubscriber {
  id: string;
  country_code: string;
  phone_number: string;
  full_phone: string;
  created_at: string;
}

export interface EarlyAccessCustomer {
  id: string;
  email: string;
  firestore_doc_id: string;
  source: string;
  eligible: boolean;
  delivery_status: 'pending' | 'sending' | 'sent' | 'failed';
  delivery_attempts: number;
  last_attempt_at: string;
  sent_at: string;
  sent_launch_iso: string;
  email_provider: string;
  message_id: string;
  delivery_error: string;
  created_at: string;
  updated_at: string;
}

export interface EarlyAccessDeliverySummary {
  timezone: string;
  early_access_enabled: boolean;
  auto_delivery_enabled: boolean;
  launch_date_iso: string;
  launch_epoch_ms: number;
  launch_formatted: string;
  delivery_offset_minutes: number;
  scheduled_delivery_epoch_ms: number;
  scheduled_delivery_formatted: string;
  window_active: boolean;
  has_store_password: boolean;
  has_deliverable_password: boolean;
  deliverable_password?: string;
  email_configured: boolean;
  email_provider: 'resend' | 'smtp' | null;
  last_scheduler_run_at: string;
  last_scheduler_error: string;
  counts: {
    total: number;
    eligible: number;
    pending: number;
    sending: number;
    sent: number;
    failed: number;
  };
}

export interface StoreSettings {
  id: string;
  early_access_enabled: boolean;
  show_countdown: boolean;
  show_store_password_box: boolean;
  show_stay_updated_section: boolean;
  launch_date_iso: string;
  launch_timezone: string;
  store_visible: boolean;
  allow_prelaunch_preview: boolean;
  store_password_enabled: boolean;
  has_store_password?: boolean;
  has_deliverable_password?: boolean;
  deliverable_password?: string;
  scheduled_delivery_iso?: string;
  password_delivery_offset_minutes?: number;
  auto_password_delivery_enabled?: boolean;
  last_scheduler_run_at?: string;
  last_scheduler_error?: string;
  currency: string;
  brand_tagline: string;
  announcement_text: string;
  whatsapp_ordering_enabled: boolean;
  whatsapp_number: string;
  site_title: string;
  site_description: string;
  og_image_url: string;
  header_location_label: string;
  homepage_cta_label: string;
  footer_about_text: string;
  instagram_handle: string;
  instagram_url: string;
  early_access_badge: string;
  early_access_heading: string;
  early_access_message: string;
  early_access_cta_label: string;
  free_shipping_enabled: boolean;
  free_shipping_label: string;
  shipping_fee: number;
  updated_at: string;
}

export interface CustomerProfile {
  id: string;
  email: string;
  full_name: string;
  phone: string;
  address_line: string;
  city: string;
  country: string;
  created_at: string;
}

export interface AuthUser {
  id: string;
  email: string;
  role: 'customer' | 'owner';
  full_name?: string;
}

export interface AdminCategorySummary {
  slug: string;
  name: string;
  visible: boolean;
  product_count: number;
  published_count: number;
  updated_at: string;
}
