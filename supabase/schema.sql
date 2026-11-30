-- CRESCENT Official Supabase Database Schema & Row Level Security
-- Run this script in your Supabase SQL Editor when connecting a live Supabase project.

create extension if not exists "pgcrypto";

-- 1. Store Settings (single configuration row id = 'default')
create table if not exists public.store_settings (
  id text primary key default 'default',
  launch_date_iso text not null default '2027-05-12T00:00:00',
  launch_timezone text not null default 'Africa/Casablanca',
  store_visible boolean not null default true,
  allow_prelaunch_preview boolean not null default false,
  store_password_enabled boolean not null default false,
  store_password_hash text not null default '',
  currency text not null default 'MAD',
  brand_tagline text not null default 'Individuality in Darkness.',
  announcement_text text not null default '',
  updated_at timestamptz not null default now()
);

insert into public.store_settings (id) values ('default')
on conflict (id) do nothing;

-- 2. Products (starts empty; owner uploads pieces via Admin Dashboard)
create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  description text not null default '',
  category text not null default 'Apparel',
  price numeric(10, 2) not null check (price >= 0),
  currency text not null default 'MAD',
  front_image_url text not null default '',
  back_image_url text not null default '',
  sizes jsonb not null default '["S","M","L","XL"]'::jsonb,
  published boolean not null default false,
  sold_out boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 3. Early Access Subscribers
create table if not exists public.early_access_subscribers (
  id uuid primary key default gen_random_uuid(),
  country_code text not null default '+212',
  phone_number text not null,
  full_phone text not null unique,
  created_at timestamptz not null default now()
);

-- 4. Customer Profiles (linked to auth.users)
create table if not exists public.customers (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null default '',
  phone text not null default '',
  address_line text not null default '',
  city text not null default '',
  country text not null default 'Morocco',
  created_at timestamptz not null default now()
);

-- 5. Orders (card payments only via PayTabs)
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null unique,
  customer_id uuid references public.customers(id) on delete set null,
  customer_email text not null,
  customer_name text not null,
  customer_phone text not null,
  shipping_address text not null,
  shipping_city text not null,
  shipping_country text not null default 'Morocco',
  items jsonb not null,
  subtotal numeric(10, 2) not null,
  total numeric(10, 2) not null,
  currency text not null default 'MAD',
  payment_method text not null default 'card_paytabs' check (payment_method = 'card_paytabs'),
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'failed', 'refunded')),
  order_status text not null default 'processing' check (order_status in ('processing', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  paytabs_tran_ref text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Customer Wishlists
create table if not exists public.wishlists (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (customer_id, product_id)
);

-- Helper: identify authorized owner role claim (managed via server-side admin passcode, not a hardcoded email)
create or replace function public.is_crescent_owner()
returns boolean
language sql
stable
as $$
  select coalesce((auth.jwt() ->> 'role') = 'owner', false);
$$;

-- Enable RLS on every table
alter table public.store_settings enable row level security;
alter table public.products enable row level security;
alter table public.early_access_subscribers enable row level security;
alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.wishlists enable row level security;

-- Store Settings Policies
create policy "Public can read store settings"
  on public.store_settings for select
  using (true);

create policy "Only owner can update store settings"
  on public.store_settings for all
  using (public.is_crescent_owner())
  with check (public.is_crescent_owner());

-- Products Policies
create policy "Public can view published products"
  on public.products for select
  using (published = true or public.is_crescent_owner());

create policy "Only owner can manage products"
  on public.products for all
  using (public.is_crescent_owner())
  with check (public.is_crescent_owner());

-- Early Access Subscribers Policies
create policy "Anyone can subscribe for early access"
  on public.early_access_subscribers for insert
  with check (true);

create policy "Only owner can read or delete subscribers"
  on public.early_access_subscribers for select
  using (public.is_crescent_owner());

create policy "Only owner can remove subscribers"
  on public.early_access_subscribers for delete
  using (public.is_crescent_owner());

-- Customers Policies
create policy "Customers can view own profile"
  on public.customers for select
  using (auth.uid() = id or public.is_crescent_owner());

create policy "Customers can update own profile"
  on public.customers for update
  using (auth.uid() = id)
  with check (auth.uid() = id);

create policy "Customers can insert own profile"
  on public.customers for insert
  with check (auth.uid() = id);

-- Orders Policies
create policy "Customers view own orders and owner views all"
  on public.orders for select
  using (auth.uid() = customer_id or public.is_crescent_owner());

create policy "Only owner updates orders"
  on public.orders for update
  using (public.is_crescent_owner())
  with check (public.is_crescent_owner());

-- Storage bucket for product photography
insert into storage.buckets (id, name, public)
values ('product-images', 'product-images', true)
on conflict (id) do nothing;

create policy "Public can read product images"
  on storage.objects for select
  using (bucket_id = 'product-images');

create policy "Only owner can upload or delete product images"
  on storage.objects for all
  using (bucket_id = 'product-images' and public.is_crescent_owner())
  with check (bucket_id = 'product-images' and public.is_crescent_owner());
