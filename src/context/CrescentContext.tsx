import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type AuthProvider,
} from 'firebase/auth';
import { apiRequest } from '../lib/api';
import { applySeoToDocument } from '../lib/applySeo';
import { computeCountdown, type CountdownState } from '../lib/countdown';
import {
  addUserFavoriteInFirestore,
  ensureUserFirestoreDoc,
  sanitizeFavorites,
  subscribeUserFavorites,
  toggleUserFavoriteInFirestore,
} from '../lib/favorites';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  CANONICAL_BASE_URL,
  extractProductSlugFromLocation,
  resolveRouteSeo,
  slugifyCollection,
} from '../lib/seo';
import { isStoreGateActive } from '../lib/storeLock';
import type {
  AuthUser,
  CartItem,
  CustomerProfile,
  Order,
  PaymentCapabilities,
  PaymentMethod,
  Product,
  PublicShippingZone,
  StoreSettings,
} from '../types/crescent';

export type AppRoute =
  | '/'
  | '/store'
  | '/early-access'
  | '/account'
  | '/admin'
  | '/owner'
  | '/payment/result';

export interface PendingCardCheckout {
  orderId: string;
  orderNumber: string;
  amount: number;
  currency: string;
  checkoutSig: string;
}

interface CrescentContextValue {
  route: string;
  routeSearch: string;
  navigate: (to: string) => void;
  settings: StoreSettings;
  shippingZones: PublicShippingZone[];
  hiddenCategories: string[];
  configLoaded: boolean;
  refreshConfig: () => Promise<void>;
  countdown: CountdownState;
  products: Product[];
  productsLoading: boolean;
  refreshProducts: () => Promise<void>;
  selectedProduct: Product | null;
  setSelectedProduct: (product: Product | null) => void;
  cart: CartItem[];
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  cartStep: 'bag' | 'checkout';
  setCartStep: (step: 'bag' | 'checkout') => void;
  preferredCheckoutMethod: PaymentMethod | null;
  setPreferredCheckoutMethod: (method: PaymentMethod | null) => void;
  openCartBag: () => void;
  openCheckoutModal: (method?: PaymentMethod) => void;
  addToCart: (product: Product, size: string, quantity: number) => void;
  updateCartQty: (productId: string, size: string, quantity: number) => void;
  removeFromCart: (productId: string, size: string) => void;
  clearCart: () => void;
  cartCount: number;
  cartSubtotal: number;
  authLoading: boolean;
  authError: string | null;
  clearAuthError: () => void;
  signInCustomerWithGoogle: () => Promise<void>;
  customerToken: string | null;
  customerUser: AuthUser | null;
  customerProfile: CustomerProfile | null;
  customerOrders: Order[];
  wishlistIds: string[];
  wishlistProducts: Product[];
  wishlistBusyId: string | null;
  pendingWishlistProductId: string | null;
  setPendingWishlistProductId: (id: string | null) => void;
  isWishlisted: (productId: string) => boolean;
  toggleWishlist: (product: Product) => Promise<'saved' | 'removed' | 'auth_required'>;
  setCustomerSession: (token: string, user: AuthUser, profile: CustomerProfile) => void;
  refreshCustomerData: () => Promise<void>;
  logoutCustomer: () => void;
  ownerToken: string | null;
  ownerEmail: string | null;
  loginOwnerWithPasscode: (email: string, passcode: string) => Promise<void>;
  setupOwnerPasscode: (email: string, passcode: string) => Promise<void>;
  updateOwnerSession: (token: string, email: string) => void;
  logoutOwner: () => void;
  storeUnlocked: boolean;
  isStoreLocked: boolean;
  isVisitorLocked: boolean;
  unlockStoreWithPassword: (password: string) => Promise<void>;
  lockStore: () => Promise<void>;
  pendingCardCheckout: PendingCardCheckout | null;
  setPendingCardCheckout: (data: PendingCardCheckout | null) => void;
  paymentGateway: string;
  paymentMethods: PaymentCapabilities;
  pendingSearchFocus: boolean;
  setPendingSearchFocus: (pending: boolean) => void;
  triggerBoutiqueIntro: () => void;
  consumePendingBoutiqueIntro: () => boolean;
}

const DEFAULT_SETTINGS: StoreSettings = {
  id: 'default',
  early_access_enabled: false,
  show_countdown: true,
  show_store_password_box: true,
  show_stay_updated_section: true,
  launch_date_iso: '2027-05-12T00:00:00',
  launch_timezone: 'Africa/Casablanca',
  store_visible: true,
  allow_prelaunch_preview: true,
  store_password_enabled: false,
  has_store_password: false,
  has_deliverable_password: false,
  password_delivery_offset_minutes: 60,
  auto_password_delivery_enabled: true,
  currency: 'MAD',
  brand_tagline: 'Deconstructed Street Armor. Born in Casablanca.',
  announcement_text: '',
  whatsapp_ordering_enabled: true,
  whatsapp_number: '',
  site_title: 'CRESCENT | Moroccan Streetwear Brand',
  site_description:
    'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.',
  og_image_url: '/og-crescent.png',
  header_location_label: 'CRESCENT · Casablanca',
  homepage_cta_label: 'ENTER',
  footer_about_text:
    'Independent Casablanca streetwear house. Reconstructed distressed denim, woodland camo underlays, weathered Moroccan archive jerseys, and calligraphic chrome graphics built in limited batches.',
  instagram_handle: '@crescentclub12',
  instagram_url: 'https://www.instagram.com/crescentclub12/',
  early_access_badge: 'Private Access',
  early_access_heading: 'Early Access Locked',
  early_access_message: '',
  early_access_cta_label: 'Notify Me',
  free_shipping_enabled: true,
  free_shipping_label: 'Free Shipping',
  shipping_fee: 0,
  updated_at: '',
};

const DEFAULT_PAYMENT_METHODS: PaymentCapabilities = {
  nardopayConfigured: false,
  webhookConfigured: false,
  whatsappOrderingConfigured: false,
  emailConfigured: false,
  emailProvider: null,
};

const CART_STORAGE_KEY = 'crescent_shopping_bag_v1';

const CrescentContext = createContext<CrescentContextValue | null>(null);

function normalizePath(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

interface CrescentBootstrapPayload {
  settings?: Partial<StoreSettings>;
  shippingZones?: PublicShippingZone[];
  hiddenCategories?: string[];
  paymentGateway?: string;
  paymentMethods?: PaymentCapabilities;
  products?: Product[];
  storeLocked?: boolean;
  storeUnlocked?: boolean;
}

function readInitialBootstrap(): CrescentBootstrapPayload | null {
  if (typeof document === 'undefined') return null;
  try {
    const el = document.getElementById('crescent-bootstrap');
    if (!el || !el.textContent) return null;
    const parsed = JSON.parse(el.textContent) as CrescentBootstrapPayload;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function isProductListingRoute(pathStr: string): boolean {
  const pathOnly = normalizePath(pathStr.split('?')[0] || '/');
  return (
    pathOnly === '/store' ||
    pathOnly.startsWith('/store/collection/') ||
    pathOnly.startsWith('/store/product/') ||
    pathOnly === '/account'
  );
}

export const CrescentProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialBootstrapRef = useRef<CrescentBootstrapPayload | null | undefined>(undefined);
  if (initialBootstrapRef.current === undefined) {
    initialBootstrapRef.current = readInitialBootstrap();
  }
  const boot = initialBootstrapRef.current;

  const [route, setRoute] = useState<string>(() => window.location.pathname + window.location.search);
  const [settings, setSettings] = useState<StoreSettings>(() =>
    boot?.settings ? { ...DEFAULT_SETTINGS, ...boot.settings } : DEFAULT_SETTINGS
  );
  const [shippingZones, setShippingZones] = useState<PublicShippingZone[]>(
    () => (Array.isArray(boot?.shippingZones) ? boot.shippingZones : [])
  );
  const [hiddenCategories, setHiddenCategories] = useState<string[]>(
    () => (Array.isArray(boot?.hiddenCategories) ? boot.hiddenCategories : [])
  );
  const [configLoaded, setConfigLoaded] = useState<boolean>(() => Boolean(boot?.settings));
  const [paymentGateway, setPaymentGateway] = useState<string>(
    () => boot?.paymentGateway || 'card_gateway_pending'
  );
  const [paymentMethods, setPaymentMethods] = useState<PaymentCapabilities>(
    () => boot?.paymentMethods || DEFAULT_PAYMENT_METHODS
  );
  const [products, setProducts] = useState<Product[]>(
    () => (Array.isArray(boot?.products) ? boot.products : [])
  );
  const [productsLoading, setProductsLoading] = useState<boolean>(
    () => !Array.isArray(boot?.products)
  );
  const hasBootstrappedProductsRef = useRef<boolean>(Array.isArray(boot?.products));
  const hasBootstrappedConfigRef = useRef<boolean>(Boolean(boot?.settings));
  const lastSyncAtRef = useRef<number>(boot ? Date.now() : 0);

  const [selectedProduct, setSelectedProductState] = useState<Product | null>(null);
  const preProductRouteRef = useRef<string>('/store');
  const lastRouteProductSlugRef = useRef<string>('');

  const setSelectedProduct = useCallback((product: Product | null) => {
    setSelectedProductState(product);
    if (typeof window === 'undefined') return;
    const currentFull = window.location.pathname + window.location.search;
    if (product) {
      if (!window.location.pathname.startsWith('/store/product/')) {
        preProductRouteRef.current =
          window.location.pathname.startsWith('/store') || window.location.pathname === '/account'
            ? currentFull
            : '/store';
      }
      const nextPath = `/store/product/${encodeURIComponent(product.slug || product.id)}`;
      if (window.location.pathname !== nextPath) {
        window.history.pushState({}, '', nextPath);
        setRoute(nextPath);
      }
    } else if (window.location.pathname.startsWith('/store/product/')) {
      const targetBack = preProductRouteRef.current || '/store';
      window.history.pushState({}, '', targetBack);
      setRoute(targetBack);
    }
  }, []);
  const [isCartOpen, setIsCartOpenState] = useState<boolean>(false);
  const [cartStep, setCartStep] = useState<'bag' | 'checkout'>('bag');
  const [preferredCheckoutMethod, setPreferredCheckoutMethod] = useState<PaymentMethod | null>(null);

  const setIsCartOpen = useCallback((open: boolean) => {
    setIsCartOpenState(open);
    if (!open) {
      setCartStep('bag');
      setPreferredCheckoutMethod(null);
    }
  }, []);

  const openCartBag = useCallback(() => {
    setCartStep('bag');
    setPreferredCheckoutMethod(null);
    setIsCartOpenState(true);
  }, []);

  const openCheckoutModal = useCallback((method?: PaymentMethod) => {
    setCartStep('checkout');
    setPreferredCheckoutMethod(method ?? null);
    setIsCartOpenState(true);
  }, []);

  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const raw = window.localStorage.getItem(CART_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Session ID tokens held strictly in React state memory (never stored in localStorage/sessionStorage)
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const [customerToken, setCustomerToken] = useState<string | null>(null);
  const [customerUser, setCustomerUser] = useState<AuthUser | null>(null);
  const [customerProfile, setCustomerProfile] = useState<CustomerProfile | null>(null);
  const [customerOrders, setCustomerOrders] = useState<Order[]>([]);
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);
  const [wishlistBusyId, setWishlistBusyId] = useState<string | null>(null);
  const [pendingWishlistProductId, setPendingWishlistProductId] = useState<string | null>(null);
  const pendingWishlistRef = useRef<string | null>(null);
  pendingWishlistRef.current = pendingWishlistProductId;
  const legacyWishlistRef = useRef<string[]>([]);
  const initializingUserDocRef = useRef<string | null>(null);

  const [ownerToken, setOwnerToken] = useState<string | null>(null);
  const [ownerEmail, setOwnerEmail] = useState<string | null>(null);
  const [storeUnlocked, setStoreUnlocked] = useState<boolean>(
    () => boot?.storeUnlocked === true
  );

  const [pendingCardCheckout, setPendingCardCheckout] = useState<PendingCardCheckout | null>(null);
  const [pendingSearchFocus, setPendingSearchFocus] = useState<boolean>(false);
  const pendingBoutiqueIntroRef = useRef<boolean>(false);

  const triggerBoutiqueIntro = useCallback(() => {
    pendingBoutiqueIntroRef.current = true;
  }, []);

  const consumePendingBoutiqueIntro = useCallback(() => {
    const wasPending = pendingBoutiqueIntroRef.current;
    pendingBoutiqueIntroRef.current = false;
    return wasPending;
  }, []);

  const [countdown, setCountdown] = useState<CountdownState>(() =>
    computeCountdown(
      boot?.settings?.launch_date_iso || DEFAULT_SETTINGS.launch_date_iso,
      boot?.settings?.launch_timezone || DEFAULT_SETTINGS.launch_timezone
    )
  );

  const isStoreLocked = useMemo(() => isStoreGateActive(settings), [settings]);
  const isVisitorLocked = isStoreLocked && !storeUnlocked;

  useEffect(() => {
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);

  useEffect(() => {
    if (!isVisitorLocked) return;
    setSelectedProductState(null);
    setIsCartOpenState(false);
    setProducts([]);
    hasBootstrappedProductsRef.current = false;
  }, [isVisitorLocked]);

  useEffect(() => {
    const onPopState = () => {
      setRoute(window.location.pathname + window.location.search);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const refreshConfig = useCallback(async () => {
    try {
      const res = await apiRequest<{
        settings?: Partial<StoreSettings>;
        shippingZones?: PublicShippingZone[];
        hiddenCategories?: string[];
        paymentGateway?: string;
        paymentMethods?: PaymentCapabilities;
        storeLocked?: boolean;
        storeUnlocked?: boolean;
      }>('/api/public/config');
      const nextSettings: StoreSettings =
        res?.settings && typeof res.settings === 'object'
          ? { ...DEFAULT_SETTINGS, ...res.settings }
          : DEFAULT_SETTINGS;
      if (res?.settings && typeof res.settings === 'object') {
        setSettings(nextSettings);
      }
      if (typeof res?.storeUnlocked === 'boolean') {
        setStoreUnlocked(res.storeUnlocked);
      } else {
        setStoreUnlocked(!isStoreGateActive(nextSettings));
      }
      const lockedNow =
        (typeof res?.storeLocked === 'boolean' ? res.storeLocked : isStoreGateActive(nextSettings)) &&
        !Boolean(res?.storeUnlocked);
      if (lockedNow) {
        setProducts([]);
        hasBootstrappedProductsRef.current = false;
        setShippingZones([]);
        setHiddenCategories([]);
      } else {
        if (Array.isArray(res?.shippingZones)) {
          setShippingZones(res.shippingZones);
        }
        if (Array.isArray(res?.hiddenCategories)) {
          setHiddenCategories(res.hiddenCategories);
        }
      }
      if (typeof res?.paymentGateway === 'string' && res.paymentGateway) {
        setPaymentGateway(res.paymentGateway);
      }
      if (res?.paymentMethods) {
        setPaymentMethods(res.paymentMethods);
      }
      lastSyncAtRef.current = Date.now();
    } catch {
      // keep defaults
    } finally {
      setConfigLoaded(true);
    }
  }, []);

  const navigate = useCallback(
    (to: string) => {
      if (to !== window.location.pathname + window.location.search) {
        window.history.pushState({}, '', to);
        setRoute(to);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      if (Date.now() - lastSyncAtRef.current > 3_000) {
        void refreshConfig();
      }
    },
    [refreshConfig]
  );

  const refreshProducts = useCallback(async () => {
    if (!hasBootstrappedProductsRef.current) {
      setProductsLoading(true);
    }
    try {
      const res = await apiRequest<{ products: Product[] }>('/api/products');
      setProducts(res.products || []);
      hasBootstrappedProductsRef.current = true;
      lastSyncAtRef.current = Date.now();
    } catch {
      setProducts([]);
      hasBootstrappedProductsRef.current = false;
    } finally {
      setProductsLoading(false);
    }
  }, []);

  // Fetch config on mount if not embedded by SSR bootstrap (or sync fresh lock state shortly after)
  useEffect(() => {
    if (!hasBootstrappedConfigRef.current) {
      void refreshConfig();
    }
  }, [refreshConfig]);

  // Fetch products only when unlocked and visiting a product-aware route
  useEffect(() => {
    if (
      configLoaded &&
      !isVisitorLocked &&
      !hasBootstrappedProductsRef.current &&
      isProductListingRoute(route)
    ) {
      void refreshProducts();
    }
  }, [configLoaded, isVisitorLocked, route, refreshProducts]);

  // Fast cross-tab/cross-device Early Access sync on focus, visibility, and lightweight periodic check
  useEffect(() => {
    const handleSyncFocus = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSyncAtRef.current < 3_000) return;
      lastSyncAtRef.current = Date.now();
      void refreshConfig();
      if (!isVisitorLocked && (hasBootstrappedProductsRef.current || isProductListingRoute(route))) {
        void refreshProducts();
      }
    };
    window.addEventListener('focus', handleSyncFocus);
    document.addEventListener('visibilitychange', handleSyncFocus);

    const routePath = normalizePath(route.split('?')[0] || '/');
    const isPortalRoute = routePath === '/admin' || routePath === '/owner' || routePath.startsWith('/owner/');
    const timer = isPortalRoute
      ? null
      : window.setInterval(() => {
          if (document.visibilityState === 'visible') {
            void refreshConfig();
          }
        }, 15_000);

    return () => {
      window.removeEventListener('focus', handleSyncFocus);
      document.removeEventListener('visibilitychange', handleSyncFocus);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [isVisitorLocked, refreshConfig, refreshProducts, route]);

  // Synchronize Customer Firebase Authentication session cleanly in memory
  const syncFirebaseUser = useCallback(
    async (fbUser: { getIdToken: () => Promise<string>; email: string | null } | null) => {
      if (!fbUser) {
        setCustomerToken(null);
        setCustomerUser(null);
        setCustomerProfile(null);
        setCustomerOrders([]);
        setWishlistIds([]);
        legacyWishlistRef.current = [];
        initializingUserDocRef.current = null;
        setAuthLoading(false);
        return;
      }

      try {
        const idToken = await fbUser.getIdToken();
        const session = await apiRequest<{
          user: AuthUser;
          profile: CustomerProfile;
        }>('/api/auth/session', { token: idToken });

        setCustomerToken(idToken);
        setCustomerUser(session.user);
        setCustomerProfile(session.profile);
      } catch (err) {
        setCustomerToken(null);
        setCustomerUser(null);
        setCustomerProfile(null);
        setCustomerOrders([]);
        setWishlistIds([]);
        legacyWishlistRef.current = [];
        initializingUserDocRef.current = null;
        setAuthError(err instanceof Error ? err.message : 'Unable to verify authentication session.');
      } finally {
        setAuthLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    let active = true;

    getRedirectResult(auth)
      .then(async (result) => {
        if (!active || !result?.user) return;
        await syncFirebaseUser(result.user);
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
        setAuthError(msg);
      });

    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      void syncFirebaseUser(fbUser);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [syncFirebaseUser]);

  // Live 1-second launch countdown tick
  const launchDateIso = settings?.launch_date_iso ?? DEFAULT_SETTINGS.launch_date_iso;
  const launchTimezone = settings?.launch_timezone ?? DEFAULT_SETTINGS.launch_timezone;
  useEffect(() => {
    const update = () => {
      setCountdown(computeCountdown(launchDateIso, launchTimezone));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [launchDateIso, launchTimezone]);

  // Sync deep-linked /store/product/:slug URLs with selectedProduct state
  useEffect(() => {
    if (isVisitorLocked) return;
    const [pathOnly] = route.split('?');
    const productSlug = extractProductSlugFromLocation(pathOnly);
    const prevSlug = lastRouteProductSlugRef.current;
    lastRouteProductSlugRef.current = productSlug;

    if (!productSlug) {
      if (prevSlug) {
        setSelectedProductState(null);
      }
      return;
    }

    const matched = products.find(
      (p) =>
        p.slug === productSlug ||
        p.id === productSlug ||
        slugifyCollection(p.slug || p.name) === slugifyCollection(productSlug)
    );
    if (matched) {
      setSelectedProductState((current) => (current?.id === matched.id ? current : matched));
    }
  }, [route, products, isVisitorLocked]);

  // Synchronize per-route and per-collection OpenGraph, Twitter, Canonical & Schema.org metadata
  useEffect(() => {
    const [pathnamePart, searchPart = ''] = route.split('?');
    const normalizedPath = normalizePath(pathnamePart);
    const effectivePath =
      isVisitorLocked && normalizedPath !== '/admin' && !normalizedPath.startsWith('/owner')
        ? '/'
        : normalizedPath;
    const seo = resolveRouteSeo({
      pathname: effectivePath,
      search: isVisitorLocked ? '' : searchPart ? `?${searchPart}` : '',
      origin: CANONICAL_BASE_URL,
      settings,
      products: isVisitorLocked ? [] : products,
      selectedProduct: isVisitorLocked ? null : selectedProduct,
    });
    applySeoToDocument(seo);
  }, [route, settings, products, selectedProduct, isVisitorLocked]);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  const isEmbeddedInAppBrowser = (): boolean => {
    const ua = navigator.userAgent || '';
    return /Instagram|FBAN|FBAV|FB_IAB|TikTok|BytedanceWebview|Snapchat|Line\/|MicroMessenger/i.test(ua);
  };

  const signInWithMobileAwareGoogle = useCallback(async (provider: AuthProvider) => {
    if (isEmbeddedInAppBrowser()) {
      throw new Error(
        'Google Sign-In is blocked inside in-app browsers (like Instagram). Copy this link and open it in Safari or Chrome.'
      );
    }

    const inIframe = window.self !== window.top;
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

    try {
      const cred = await signInWithPopup(auth, provider);
      return cred;
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: string }).code || '')
          : '';

      const shouldTryRedirect =
        !inIframe &&
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment' ||
          (isMobile && (code === 'auth/cancelled-popup-request' || code === 'auth/internal-error')));

      if (shouldTryRedirect) {
        await signInWithRedirect(auth, provider);
        return null;
      }

      if (code === 'auth/popup-closed-by-user') {
        throw new Error('Google sign-in window was closed before completing.');
      }
      if (code === 'auth/popup-blocked') {
        throw new Error(
          'Your phone browser blocked the Google sign-in popup. Please allow popups or open this page directly in Safari or Chrome.'
        );
      }
      if (code === 'auth/network-request-failed') {
        throw new Error('Network error while connecting to Google. Check your connection and try again.');
      }
      throw err instanceof Error ? err : new Error('Unable to sign in with Google.');
    }
  }, []);

  const signInCustomerWithGoogle = useCallback(async () => {
    setAuthError(null);
    const cred = await signInWithMobileAwareGoogle(googleAuthProvider);
    if (cred) {
      await syncFirebaseUser(cred.user);
    }
  }, [signInWithMobileAwareGoogle, syncFirebaseUser]);

  const addToCart = useCallback((product: Product, size: string, quantity: number) => {
    setCart((prev) => {
      const idx = prev.findIndex((item) => item.productId === product.id && item.size === size);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: Math.min(20, next[idx].quantity + quantity) };
        return next;
      }
      return [
        ...prev,
        {
          productId: product.id,
          name: product.name,
          price: product.price,
          currency: product.currency,
          size,
          quantity,
          front_image_url: product.front_image_url,
        },
      ];
    });
  }, []);

  const updateCartQty = useCallback((productId: string, size: string, quantity: number) => {
    if (quantity <= 0) {
      setCart((prev) => prev.filter((item) => !(item.productId === productId && item.size === size)));
      return;
    }
    setCart((prev) =>
      prev.map((item) =>
        item.productId === productId && item.size === size
          ? { ...item, quantity: Math.min(20, quantity) }
          : item
      )
    );
  }, []);

  const removeFromCart = useCallback((productId: string, size: string) => {
    setCart((prev) => prev.filter((item) => !(item.productId === productId && item.size === size)));
  }, []);

  const clearCart = useCallback(() => {
    setCart([]);
  }, []);

  const cartCount = useMemo(() => cart.reduce((sum, item) => sum + item.quantity, 0), [cart]);
  const cartSubtotal = useMemo(() => cart.reduce((sum, item) => sum + item.price * item.quantity, 0), [cart]);

  const wishlistProducts = useMemo(() => {
    if (wishlistIds.length === 0) return [];
    const byId = new Map(products.map((p) => [p.id, p]));
    return wishlistIds
      .map((id) => byId.get(id))
      .filter((p): p is Product => Boolean(p));
  }, [products, wishlistIds]);

  const refreshCustomerData = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const freshToken = await auth.currentUser.getIdToken();
      setCustomerToken(freshToken);

      const data = await apiRequest<{
        profile: CustomerProfile | null;
        orders: Order[];
        wishlistIds?: string[];
      }>('/api/customer/me', {
        token: freshToken,
      });
      if (data.profile) setCustomerProfile(data.profile);
      setCustomerOrders(data.orders || []);
      if (Array.isArray(data.wishlistIds)) {
        legacyWishlistRef.current = sanitizeFavorites(data.wishlistIds);
      }
    } catch {
      // keep existing state
    }
  }, []);

  const isWishlisted = useCallback(
    (productId: string) => wishlistIds.includes(productId),
    [wishlistIds]
  );

  const toggleWishlist = useCallback(
    async (product: Product): Promise<'saved' | 'removed' | 'auth_required'> => {
      if (!auth.currentUser || !customerToken) {
        setPendingWishlistProductId(product.id);
        return 'auth_required';
      }

      const currentlySaved = wishlistIds.includes(product.id);
      setWishlistBusyId(product.id);
      try {
        const result = await toggleUserFavoriteInFirestore(
          auth.currentUser,
          product.id,
          currentlySaved
        );
        setWishlistIds(result.favorites);
        return result.saved ? 'saved' : 'removed';
      } finally {
        setWishlistBusyId(null);
      }
    },
    [customerToken, wishlistIds]
  );

  const setCustomerSession = useCallback((token: string, user: AuthUser, profile: CustomerProfile) => {
    setCustomerToken(token);
    setCustomerUser(user);
    setCustomerProfile(profile);
  }, []);

  useEffect(() => {
    if (!customerToken || !auth.currentUser) {
      setCustomerOrders([]);
      setWishlistIds([]);
      initializingUserDocRef.current = null;
      return;
    }

    const currentUser = auth.currentUser;
    void refreshCustomerData();

    const unsubscribeFavorites = subscribeUserFavorites(
      currentUser.uid,
      (favorites, exists) => {
        if (exists) {
          setWishlistIds(favorites);
          const pendingId = pendingWishlistRef.current;
          if (pendingId) {
            setPendingWishlistProductId(null);
            void addUserFavoriteInFirestore(currentUser, pendingId)
              .then((updated) => {
                setWishlistIds(updated);
              })
              .catch(() => {
                // ignore if product ID invalid or permission error
              });
          }
          return;
        }

        if (initializingUserDocRef.current !== currentUser.uid) {
          initializingUserDocRef.current = currentUser.uid;
          const pendingId = pendingWishlistRef.current;
          if (pendingId) setPendingWishlistProductId(null);
          const seed = [
            ...(pendingId ? [pendingId] : []),
            ...legacyWishlistRef.current,
          ];
          void ensureUserFirestoreDoc(currentUser, seed)
            .then((initialized) => {
              setWishlistIds(initialized);
            })
            .catch(() => {
              initializingUserDocRef.current = null;
            });
        }
      },
      () => {
        // Structured error already logged by handleFirestoreError
      }
    );

    return () => {
      unsubscribeFavorites();
    };
  }, [customerToken, refreshCustomerData]);

  const logoutCustomer = useCallback(() => {
    void signOut(auth);
  }, []);

  const loginOwnerWithPasscode = useCallback(async (email: string, passcode: string) => {
    const res = await apiRequest<{ token: string; user?: { email?: string } }>('/api/admin/login', {
      method: 'POST',
      body: { email, passcode },
    });
    setOwnerToken(res.token);
    setOwnerEmail(res.user?.email || email.trim().toLowerCase());
  }, []);

  const setupOwnerPasscode = useCallback(async (email: string, passcode: string) => {
    const res = await apiRequest<{ token: string; user?: { email?: string } }>('/api/admin/setup', {
      method: 'POST',
      body: { email, passcode },
    });
    setOwnerToken(res.token);
    setOwnerEmail(res.user?.email || email.trim().toLowerCase());
  }, []);

  const updateOwnerSession = useCallback((token: string, email: string) => {
    setOwnerToken(token);
    setOwnerEmail(email.trim().toLowerCase());
  }, []);

  const logoutOwner = useCallback(() => {
    setOwnerToken(null);
    setOwnerEmail(null);
  }, []);

  const unlockStoreWithPassword = useCallback(
    async (password: string) => {
      await apiRequest<{ unlocked: boolean }>('/api/public/unlock-store', {
        method: 'POST',
        body: { password },
      });
      setStoreUnlocked(true);
      await Promise.all([refreshConfig(), refreshProducts()]);
    },
    [refreshConfig, refreshProducts]
  );

  const lockStore = useCallback(async () => {
    await apiRequest<{ unlocked: boolean }>('/api/public/lock-store', {
      method: 'POST',
    });
    setStoreUnlocked(false);
    setSelectedProductState(null);
    setIsCartOpenState(false);
    setProducts([]);
    hasBootstrappedProductsRef.current = false;
    await refreshConfig();
  }, [refreshConfig]);

  const [routePathRaw, routeQueryRaw = ''] = route.split('?');
  const normalizedRoutePath = normalizePath(routePathRaw);
  const routeSearch = routeQueryRaw ? `?${routeQueryRaw}` : '';

  const value = useMemo<CrescentContextValue>(
    () => ({
      route: normalizedRoutePath,
      routeSearch,
      navigate,
      settings,
      shippingZones,
      hiddenCategories,
      configLoaded,
      refreshConfig,
      countdown,
      products,
      productsLoading,
      refreshProducts,
      selectedProduct,
      setSelectedProduct,
      cart,
      isCartOpen,
      setIsCartOpen,
      cartStep,
      setCartStep,
      preferredCheckoutMethod,
      setPreferredCheckoutMethod,
      openCartBag,
      openCheckoutModal,
      addToCart,
      updateCartQty,
      removeFromCart,
      clearCart,
      cartCount,
      cartSubtotal,
      authLoading,
      authError,
      clearAuthError,
      signInCustomerWithGoogle,
      customerToken,
      customerUser,
      customerProfile,
      customerOrders,
      wishlistIds,
      wishlistProducts,
      wishlistBusyId,
      pendingWishlistProductId,
      setPendingWishlistProductId,
      isWishlisted,
      toggleWishlist,
      setCustomerSession,
      refreshCustomerData,
      logoutCustomer,
      ownerToken,
      ownerEmail,
      loginOwnerWithPasscode,
      setupOwnerPasscode,
      updateOwnerSession,
      logoutOwner,
      storeUnlocked,
      isStoreLocked,
      isVisitorLocked,
      unlockStoreWithPassword,
      lockStore,
      pendingCardCheckout,
      setPendingCardCheckout,
      paymentGateway,
      paymentMethods,
      pendingSearchFocus,
      setPendingSearchFocus,
      triggerBoutiqueIntro,
      consumePendingBoutiqueIntro,
    }),
    [
      normalizedRoutePath,
      routeSearch,
      navigate,
      settings,
      shippingZones,
      hiddenCategories,
      configLoaded,
      refreshConfig,
      countdown,
      products,
      productsLoading,
      refreshProducts,
      selectedProduct,
      cart,
      isCartOpen,
      setIsCartOpen,
      cartStep,
      preferredCheckoutMethod,
      openCartBag,
      openCheckoutModal,
      addToCart,
      updateCartQty,
      removeFromCart,
      clearCart,
      cartCount,
      cartSubtotal,
      authLoading,
      authError,
      clearAuthError,
      signInCustomerWithGoogle,
      customerToken,
      customerUser,
      customerProfile,
      customerOrders,
      wishlistIds,
      wishlistProducts,
      wishlistBusyId,
      pendingWishlistProductId,
      isWishlisted,
      toggleWishlist,
      setCustomerSession,
      refreshCustomerData,
      logoutCustomer,
      ownerToken,
      ownerEmail,
      loginOwnerWithPasscode,
      setupOwnerPasscode,
      updateOwnerSession,
      logoutOwner,
      storeUnlocked,
      isStoreLocked,
      isVisitorLocked,
      unlockStoreWithPassword,
      lockStore,
      pendingCardCheckout,
      paymentGateway,
      paymentMethods,
      pendingSearchFocus,
      triggerBoutiqueIntro,
      consumePendingBoutiqueIntro,
    ]
  );

  return <CrescentContext.Provider value={value}>{children}</CrescentContext.Provider>;
};

export function useCrescent(): CrescentContextValue {
  const ctx = useContext(CrescentContext);
  if (!ctx) throw new Error('useCrescent must be used inside CrescentProvider');
  return ctx;
}
