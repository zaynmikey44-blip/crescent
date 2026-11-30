import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  Download,
  ExternalLink,
  MessageCircle,
  Minus,
  Plus,
  Receipt as ReceiptIcon,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCrescent } from '../context/CrescentContext';
import { apiRequest, formatMoney } from '../lib/api';
import { auth } from '../lib/firebase';
import { getResponsiveImageProps } from '../lib/media';
import { initializeCustomerOrderTracking } from '../lib/orderTracking';
import { downloadOrderReceiptPdf } from '../lib/receiptPdf';
import type { Order, OrderItem, OrderStatus, PaymentMethod } from '../types/crescent';
import { CrescentLogo3D } from './CrescentLogo3D';
import { ReceiptModal } from './ReceiptModal';

type CheckoutHandoff =
  | {
      type: 'nardopay';
      url: string;
      orderId: string;
      orderNumber: string;
      retryToken?: string;
      total: number;
      currency: string;
      shippingFee?: number;
      freeShippingApplied?: boolean;
      freeShippingLabel?: string;
      order?: Order;
    }
  | {
      type: 'whatsapp';
      url: string;
      orderId: string;
      orderNumber: string;
      retryToken?: string;
      total: number;
      currency: string;
      shippingFee?: number;
      freeShippingApplied?: boolean;
      freeShippingLabel?: string;
      order?: Order;
    };

const MODAL_INPUT_CLASS =
  'w-full rounded-xl border border-white/20 bg-black/90 px-4 py-3.5 text-base sm:text-sm text-white placeholder:text-[11px] placeholder:tracking-[0.14em] placeholder:uppercase placeholder:text-neutral-500 transition-colors focus:border-[#B85C62] focus:outline-none';

export const CartDrawer: React.FC = () => {
  const {
    cart,
    cartCount,
    isCartOpen,
    setIsCartOpen,
    cartStep,
    setCartStep,
    preferredCheckoutMethod,
    setPreferredCheckoutMethod,
    updateCartQty,
    removeFromCart,
    clearCart,
    cartSubtotal,
    settings,
    refreshConfig,
    shippingZones,
    paymentMethods,
    customerProfile,
    customerToken,
    ownerToken,
    navigate,
  } = useCrescent();

  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [shippingAddress, setShippingAddress] = useState('');
  const [shippingCity, setShippingCity] = useState('');
  const [shippingCountry, setShippingCountry] = useState('');
  const [customCountryInput, setCustomCountryInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkoutHandoff, setCheckoutHandoff] = useState<CheckoutHandoff | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [loadingReceipt, setLoadingReceipt] = useState(false);

  const [quickWaInput, setQuickWaInput] = useState('');
  const [savingQuickWa, setSavingQuickWa] = useState(false);

  const availableMethods = useMemo(() => {
    const list: Array<{
      id: PaymentMethod;
      shortLabel: string;
      title: string;
      subtitle: string;
      icon: React.ReactNode;
    }> = [];

    if (paymentMethods.nardopayConfigured) {
      list.push({
        id: 'nardopay',
        shortLabel: 'Card · NardoPay',
        title: 'Card Payment (Visa / Mastercard)',
        subtitle: 'Encrypted hosted checkout via NardoPay',
        icon: <CreditCard className="h-4 w-4 shrink-0" />,
      });
    }

    if (settings.whatsapp_ordering_enabled) {
      list.push({
        id: 'whatsapp',
        shortLabel: 'WhatsApp',
        title: 'Order via WhatsApp',
        subtitle: paymentMethods.whatsappOrderingConfigured
          ? 'Confirm directly with CRESCENT on WhatsApp · 0 gateway fees'
          : 'Add your WhatsApp Business number in Admin to activate',
        icon: <MessageCircle className="h-4 w-4 shrink-0" />,
      });
    }

    return list;
  }, [
    paymentMethods.nardopayConfigured,
    paymentMethods.whatsappOrderingConfigured,
    settings.whatsapp_ordering_enabled,
  ]);

  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>('nardopay');

  useEffect(() => {
    if (preferredCheckoutMethod) {
      if (availableMethods.some((m) => m.id === preferredCheckoutMethod)) {
        setSelectedMethod(preferredCheckoutMethod);
        setErrorMsg(null);
      }
      setPreferredCheckoutMethod(null);
      return;
    }
    if (availableMethods.length > 0 && !availableMethods.some((m) => m.id === selectedMethod)) {
      setSelectedMethod(availableMethods[0].id);
    }
  }, [availableMethods, preferredCheckoutMethod, setPreferredCheckoutMethod, selectedMethod]);

  const destinationOptions = useMemo(() => {
    const list: Array<{ label: string; zoneId: string }> = [];
    const seen = new Set<string>();
    for (const z of shippingZones) {
      if (z.id === 'other') {
        if (z.supported_countries.length > 0) {
          for (const c of z.supported_countries) {
            if (!seen.has(c.toLowerCase())) {
              seen.add(c.toLowerCase());
              list.push({ label: c, zoneId: z.id });
            }
          }
        } else {
          list.push({ label: '__CUSTOM__', zoneId: z.id });
        }
      } else if (!seen.has(z.country_name.toLowerCase())) {
        seen.add(z.country_name.toLowerCase());
        list.push({ label: z.country_name, zoneId: z.id });
      }
    }
    return list;
  }, [shippingZones]);

  useEffect(() => {
    if (destinationOptions.length === 0) {
      setShippingCountry('');
      return;
    }
    if (
      shippingCountry &&
      destinationOptions.some((opt) => opt.label.toLowerCase() === shippingCountry.toLowerCase())
    ) {
      return;
    }
    const profileCountry = customerProfile?.country?.trim();
    const matchedProfile = profileCountry
      ? destinationOptions.find((opt) => opt.label.toLowerCase() === profileCountry.toLowerCase())
      : undefined;
    setShippingCountry(matchedProfile ? matchedProfile.label : destinationOptions[0].label);
  }, [destinationOptions, customerProfile?.country, shippingCountry]);

  useEffect(() => {
    if (customerProfile) {
      setCustomerName((prev) => prev || customerProfile.full_name);
      setCustomerEmail((prev) => prev || customerProfile.email);
      setCustomerPhone((prev) => prev || customerProfile.phone);
      setShippingAddress((prev) => prev || customerProfile.address_line);
      setShippingCity((prev) => prev || customerProfile.city);
    }
  }, [customerProfile]);

  useEffect(() => {
    if (!isCartOpen) {
      setErrorMsg(null);
      setCheckoutHandoff(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsCartOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isCartOpen, setIsCartOpen]);

  const resolvedCountry =
    shippingCountry === '__CUSTOM__' ? customCountryInput.trim() : shippingCountry.trim();

  const selectedZone = useMemo(() => {
    if (!resolvedCountry) return null;
    const normalized = resolvedCountry.toLowerCase();
    return (
      shippingZones.find((z) => z.country_name.toLowerCase() === normalized) ||
      shippingZones.find((z) => z.supported_countries.some((c) => c.toLowerCase() === normalized)) ||
      (shippingCountry === '__CUSTOM__'
        ? shippingZones.find((z) => z.id === 'other') || null
        : null)
    );
  }, [resolvedCountry, shippingCountry, shippingZones]);

  const activeCurrency = settings.currency || cart[0]?.currency || 'MAD';
  const freeShippingEnabled = Boolean(settings.free_shipping_enabled);
  const freeShippingLabel = freeShippingEnabled
    ? (settings.free_shipping_label || '').trim() || 'Free Shipping'
    : '';
  const shippingAmount = freeShippingEnabled ? 0 : Math.max(0, Number(settings.shipping_fee || 0));
  const taxAmount = 0;
  const orderTotal = Math.round((cartSubtotal + shippingAmount + taxAmount) * 100) / 100;

  const isWhatsAppSelected = selectedMethod === 'whatsapp';
  const whatsappNotReady = isWhatsAppSelected && !paymentMethods.whatsappOrderingConfigured;
  const showCenteredCheckout = cartStep === 'checkout' || Boolean(checkoutHandoff);

  const handleOpenHandoffReceipt = async (downloadImmediately = false) => {
    if (!checkoutHandoff) return;
    if (checkoutHandoff.order) {
      if (downloadImmediately) {
        await downloadOrderReceiptPdf(checkoutHandoff.order);
      } else {
        setReceiptOrder(checkoutHandoff.order);
      }
      return;
    }

    setLoadingReceipt(true);
    setErrorMsg(null);
    try {
      const qs = checkoutHandoff.retryToken
        ? `?rt=${encodeURIComponent(checkoutHandoff.retryToken)}`
        : '';
      const res = await apiRequest<{ order: Order }>(
        `/api/orders/${encodeURIComponent(checkoutHandoff.orderId)}/receipt${qs}`,
        { token: customerToken }
      );
      if (downloadImmediately) {
        await downloadOrderReceiptPdf(res.order);
      } else {
        setReceiptOrder(res.order);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load order receipt.');
    } finally {
      setLoadingReceipt(false);
    }
  };

  const handleSaveQuickWhatsApp = async () => {
    if (!ownerToken) return;
    setErrorMsg(null);
    setSavingQuickWa(true);
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT',
        token: ownerToken,
        body: {
          whatsapp_ordering_enabled: true,
          whatsapp_number: quickWaInput.trim(),
        },
      });
      await refreshConfig();
      setQuickWaInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save WhatsApp number.');
    } finally {
      setSavingQuickWa(false);
    }
  };

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (cart.length === 0) {
      setErrorMsg('Your bag is empty.');
      return;
    }

    if (availableMethods.length === 0) {
      setErrorMsg('No payment or ordering method is currently available.');
      return;
    }

    if (isWhatsAppSelected && !paymentMethods.whatsappOrderingConfigured) {
      setErrorMsg(
        ownerToken
          ? 'Save your CRESCENT WhatsApp Business number above (or in Admin → Store Settings) to enable WhatsApp orders.'
          : 'WhatsApp ordering is awaiting the store WhatsApp Business number in Admin → Store Settings. You can pay via Card or check back shortly.'
      );
      return;
    }

    if (shippingZones.length === 0 || !resolvedCountry) {
      setErrorMsg('Select an enabled shipping destination before proceeding.');
      return;
    }

    const digits = customerPhone.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      setErrorMsg('Enter a valid phone number (7 to 15 digits).');
      return;
    }

    const cleanEmail = customerEmail.trim();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setErrorMsg('Enter a valid email address for order confirmation.');
      return;
    }

    if (!isWhatsAppSelected && shippingAddress.trim().length < 4) {
      setErrorMsg('Enter your delivery street address.');
      return;
    }

    setSubmitting(true);

    try {
      if (isWhatsAppSelected) {
        const res = await apiRequest<{
          mode: 'whatsapp';
          orderId: string;
          orderNumber: string;
          whatsappUrl: string;
          retryToken?: string;
          items?: OrderItem[];
          subtotal?: number;
          shippingFee?: number;
          freeShippingApplied?: boolean;
          freeShippingLabel?: string;
          total: number;
          currency: string;
          orderStatus?: OrderStatus;
          order?: Order;
        }>('/api/checkout/whatsapp-order', {
          method: 'POST',
          token: customerToken,
          body: {
            customer_name: customerName,
            customer_email: customerEmail.trim(),
            customer_phone: customerPhone,
            shipping_address: shippingAddress.trim(),
            shipping_city: shippingCity,
            shipping_country: resolvedCountry,
            payment_method: 'whatsapp',
            items: cart.map((item) => ({
              productId: item.productId,
              size: item.size,
              quantity: item.quantity,
            })),
          },
        });

        if (res.retryToken) {
          try {
            window.sessionStorage.setItem(`crescent_retry_${res.orderId}`, res.retryToken);
          } catch {
            // ignore storage restrictions
          }
        }

        const verifiedItems =
          res.items && res.items.length > 0
            ? res.items
            : cart.map((item) => ({
                productId: item.productId,
                name: item.name,
                price: item.price,
                size: item.size,
                quantity: item.quantity,
                front_image_url: item.front_image_url,
              }));
        const verifiedSubtotal = typeof res.subtotal === 'number' ? res.subtotal : res.total;

        if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
          try {
            await initializeCustomerOrderTracking({
              orderId: res.orderId,
              orderNumber: res.orderNumber,
              customerId: auth.currentUser.uid,
              customerName,
              customerEmail: customerEmail.trim(),
              customerPhone,
              shippingAddress: shippingAddress.trim(),
              shippingCity,
              shippingCountry: resolvedCountry,
              subtotal: verifiedSubtotal,
              total: res.total,
              currency: res.currency,
              orderStatus: 'awaiting_verification',
              items: verifiedItems,
            });
          } catch (trackingErr) {
            console.error('Unable to initialize Firestore order tracking:', trackingErr);
          }
        }

        clearCart();
        setCheckoutHandoff({
          type: 'whatsapp',
          url: res.whatsappUrl,
          orderId: res.orderId,
          orderNumber: res.orderNumber,
          retryToken: res.retryToken,
          total: res.total,
          currency: res.currency,
          shippingFee: res.shippingFee ?? shippingAmount,
          freeShippingApplied: res.freeShippingApplied ?? freeShippingEnabled,
          freeShippingLabel: res.freeShippingLabel ?? freeShippingLabel,
          order: res.order,
        });
        return;
      }

      const res = await apiRequest<{
        mode: 'nardopay_redirect';
        redirectUrl?: string;
        orderId: string;
        orderNumber: string;
        retryToken?: string;
        items?: OrderItem[];
        subtotal?: number;
        shippingFee?: number;
        freeShippingApplied?: boolean;
        freeShippingLabel?: string;
        total?: number;
        currency?: string;
      }>('/api/checkout/create-payment', {
        method: 'POST',
        token: customerToken,
        body: {
          customer_name: customerName,
          customer_email: customerEmail,
          customer_phone: customerPhone,
          shipping_address: shippingAddress,
          shipping_city: shippingCity,
          shipping_country: resolvedCountry,
          payment_method: 'nardopay',
          items: cart.map((item) => ({
            productId: item.productId,
            size: item.size,
            quantity: item.quantity,
          })),
        },
      });

      if (res.retryToken) {
        try {
          window.sessionStorage.setItem(`crescent_retry_${res.orderId}`, res.retryToken);
        } catch {
          // ignore storage restrictions
        }
      }

      const verifiedCardItems =
        res.items && res.items.length > 0
          ? res.items
          : cart.map((item) => ({
              productId: item.productId,
              name: item.name,
              price: item.price,
              size: item.size,
              quantity: item.quantity,
              front_image_url: item.front_image_url,
            }));
      const verifiedCardSubtotal = typeof res.subtotal === 'number' ? res.subtotal : cartSubtotal;
      const verifiedCardTotal = typeof res.total === 'number' ? res.total : orderTotal;
      const verifiedCurrency = res.currency || activeCurrency;

      if (auth.currentUser?.uid && auth.currentUser.emailVerified) {
        try {
          await initializeCustomerOrderTracking({
            orderId: res.orderId,
            orderNumber: res.orderNumber,
            customerId: auth.currentUser.uid,
            customerName,
            customerEmail,
            customerPhone,
            shippingAddress,
            shippingCity,
            shippingCountry: resolvedCountry,
            subtotal: verifiedCardSubtotal,
            total: verifiedCardTotal,
            currency: verifiedCurrency,
            orderStatus: 'processing',
            items: verifiedCardItems,
          });
        } catch (trackingErr) {
          console.error('Unable to initialize Firestore order tracking:', trackingErr);
        }
      }

      if (res.mode === 'nardopay_redirect' && res.redirectUrl) {
        const inIframe = window.self !== window.top;
        if (!inIframe) {
          window.location.href = res.redirectUrl;
          return;
        }
        setCheckoutHandoff({
          type: 'nardopay',
          url: res.redirectUrl,
          orderId: res.orderId,
          orderNumber: res.orderNumber,
          retryToken: res.retryToken,
          total: verifiedCardTotal,
          currency: verifiedCurrency,
          shippingFee: res.shippingFee ?? shippingAmount,
          freeShippingApplied: res.freeShippingApplied ?? freeShippingEnabled,
          freeShippingLabel: res.freeShippingLabel ?? freeShippingLabel,
        });
        return;
      }

      setIsCartOpen(false);
      navigate(
        `/payment/result?orderId=${encodeURIComponent(res.orderId)}&provider=nardopay${
          res.retryToken ? `&rt=${encodeURIComponent(res.retryToken)}` : ''
        }`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to complete checkout.');
    } finally {
      setSubmitting(false);
    }
  };

  const leadItem = cart[0];
  const activeMethodMeta = availableMethods.find((m) => m.id === selectedMethod);
  const submitLabel = isWhatsAppSelected
    ? submitting
      ? 'Preparing WhatsApp Order...'
      : `Order on WhatsApp · ${formatMoney(orderTotal, activeCurrency)}`
    : submitting
      ? 'Connecting to NardoPay...'
      : `Pay Now · ${formatMoney(orderTotal, activeCurrency)}`;

  return (
    <>
    <AnimatePresence>
      {isCartOpen && showCenteredCheckout && (
        <div
          key="crescent-centered-checkout"
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="CRESCENT Checkout"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setIsCartOpen(false)}
            className="fixed inset-0 bg-black/80 backdrop-blur-md"
          />

          <motion.div
            initial={{ opacity: 0, y: 18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.97 }}
            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 max-h-[92dvh] w-full max-w-[440px] overflow-y-auto rounded-2xl border border-[#B85C62]/45 bg-[#08080A]/96 p-5 sm:p-7 text-white shadow-[0_24px_80px_rgba(0,0,0,0.92)] backdrop-blur-lg"
          >
            {/* Modal Top Controls + Centered CRESCENT Logo */}
            <div className="relative flex items-center justify-center pb-5">
              {!checkoutHandoff && cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setCartStep('bag');
                  }}
                  aria-label="Back to shopping bag"
                  className="absolute left-0 top-0 inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-2.5 text-[11px] tracking-[0.14em] uppercase text-neutral-300 transition-colors hover:bg-white/10 hover:text-[#D99A9D]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Bag</span>
                </button>
              )}

              <CrescentLogo3D size="sm" interactive={false} />

              <button
                type="button"
                onClick={() => setIsCartOpen(false)}
                aria-label="Close checkout"
                className="absolute right-0 top-0 flex h-9 w-9 items-center justify-center rounded-full text-neutral-300 transition-colors hover:bg-white/10 hover:text-[#D99A9D]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {checkoutHandoff ? (
              <div className="space-y-5 pt-2">
                <div className="rounded-xl border border-[#B85C62]/40 bg-black/90 p-5 text-center space-y-3">
                  <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[#B85C62]/70 bg-[#873D43] text-white">
                    {checkoutHandoff.type === 'whatsapp' ? (
                      <MessageCircle className="h-5 w-5" />
                    ) : (
                      <CheckCircle2 className="h-5 w-5" />
                    )}
                  </div>
                  <p className="font-mono text-[11px] tracking-[0.18em] uppercase text-neutral-300">
                    {checkoutHandoff.orderNumber}
                  </p>
                  {checkoutHandoff.type === 'whatsapp' && (
                    <span className="inline-block border border-[#B85C62]/60 bg-[#57282D]/60 px-2.5 py-0.5 font-mono text-[10px] tracking-[0.14em] uppercase text-[#D99A9D]">
                      Awaiting Owner Verification
                    </span>
                  )}
                  <h2 className="font-display text-2xl tracking-wide text-[#D99A9D]">
                    {checkoutHandoff.type === 'whatsapp'
                      ? 'Order Ready for WhatsApp'
                      : 'NardoPay Link Ready'}
                  </h2>
                  <p className="text-xs leading-relaxed text-[#BDBDBD]">
                    {checkoutHandoff.type === 'whatsapp'
                      ? `Recorded at store price (${formatMoney(checkoutHandoff.total, checkoutHandoff.currency)}${
                          checkoutHandoff.freeShippingApplied
                            ? `, ${checkoutHandoff.freeShippingLabel || 'Free Shipping'}`
                            : (checkoutHandoff.shippingFee || 0) > 0
                              ? `, incl. ${formatMoney(checkoutHandoff.shippingFee!, checkoutHandoff.currency)} shipping`
                              : ''
                        }) with status Awaiting Owner Verification. Final prices & payment are verified directly from CRESCENT records.`
                      : `Initialized for ${formatMoney(checkoutHandoff.total, checkoutHandoff.currency)}${
                          checkoutHandoff.freeShippingApplied
                            ? ` with ${checkoutHandoff.freeShippingLabel || 'Free Shipping'}`
                            : ''
                        }. Open NardoPay below to enter your card details.`}
                  </p>
                </div>

                {errorMsg && (
                  <div className="rounded-xl border border-white/35 bg-white/10 px-4 py-3 text-xs text-white">
                    {errorMsg}
                  </div>
                )}

                <div className="space-y-2.5">
                  <a
                    href={checkoutHandoff.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex w-full min-h-[50px] items-center justify-center gap-2 rounded-xl border border-[#B85C62]/75 bg-[#873D43] px-6 py-3.5 text-xs font-bold tracking-[0.18em] uppercase text-white transition-all hover:bg-[#B85C62]"
                  >
                    <span>
                      {checkoutHandoff.type === 'whatsapp'
                        ? 'Send Order on WhatsApp'
                        : 'Open NardoPay Checkout'}
                    </span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={loadingReceipt}
                      onClick={() => void handleOpenHandoffReceipt(false)}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/25 bg-black px-3 py-2 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:border-[#B85C62] hover:bg-[#57282D]/50 hover:text-white disabled:opacity-50"
                    >
                      <ReceiptIcon className="h-3.5 w-3.5" />
                      <span>{loadingReceipt ? 'Loading...' : 'View Receipt'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={loadingReceipt}
                      onClick={() => void handleOpenHandoffReceipt(true)}
                      className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-white/25 bg-black px-3 py-2 text-[11px] font-semibold tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D] disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download PDF</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      const targetUrl = `/payment/result?orderId=${encodeURIComponent(
                        checkoutHandoff.orderId
                      )}&provider=${checkoutHandoff.type}${
                        checkoutHandoff.retryToken
                          ? `&rt=${encodeURIComponent(checkoutHandoff.retryToken)}`
                          : ''
                      }`;
                      setCheckoutHandoff(null);
                      setIsCartOpen(false);
                      navigate(targetUrl);
                    }}
                    className="w-full min-h-[44px] rounded-xl border border-white/25 px-5 py-2.5 text-xs tracking-[0.16em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                  >
                    {checkoutHandoff.type === 'whatsapp'
                      ? 'View Order Status'
                      : 'Check Payment Status'}
                  </button>

                  {checkoutHandoff.type === 'nardopay' && (
                    <button
                      type="button"
                      onClick={() => setCheckoutHandoff(null)}
                      className="w-full min-h-[38px] text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD] hover:text-[#D99A9D]"
                    >
                      Back to Checkout Form
                    </button>
                  )}
                </div>
              </div>
            ) : cart.length === 0 ? (
              <div className="py-8 text-center space-y-4">
                <p className="font-display text-2xl text-neutral-200">Your bag is empty.</p>
                <p className="text-xs text-neutral-500">
                  Select a CRESCENT piece first to continue to checkout.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setIsCartOpen(false);
                    navigate('/store');
                  }}
                  className="min-h-[44px] rounded-xl border border-white/25 px-6 py-2.5 text-xs tracking-[0.16em] uppercase text-white hover:bg-white hover:text-black"
                >
                  Explore Collection
                </button>
              </div>
            ) : (
              <form id="crescent-checkout-form" onSubmit={handleCheckoutSubmit} className="space-y-4">
                {/* Compact Product Summary Row (matches Reference Layout) */}
                {leadItem && (
                  <div className="rounded-xl border border-white/15 bg-black/90 p-3.5 space-y-3">
                    <div className="flex items-center gap-4">
                      <div className="relative h-20 w-20 shrink-0 rounded-xl border border-white/15 bg-[#121212] p-1">
                        {leadItem.front_image_url ? (
                          <img
                            {...getResponsiveImageProps(leadItem.front_image_url, 'thumb')}
                            width={80}
                            height={80}
                            loading="lazy"
                            decoding="async"
                            alt={leadItem.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full rounded-lg object-contain"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[10px] tracking-widest uppercase text-neutral-600">
                            CRESCENT
                          </div>
                        )}
                        <span
                          aria-label={`${cartCount} items`}
                          className="absolute -right-2 -top-2 flex h-6 min-w-[24px] items-center justify-center rounded-full bg-[#D99A9D] px-1.5 font-mono text-xs font-bold text-[#0B0607] tabular-nums shadow"
                        >
                          {cartCount}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1 space-y-1">
                        <h2 className="truncate text-xs sm:text-sm font-semibold tracking-[0.08em] uppercase text-white">
                          {cart.length === 1
                            ? leadItem.name
                            : `${leadItem.name} + ${cart.length - 1} more`}
                        </h2>
                        <p className="font-mono text-xs tracking-[0.08em] uppercase text-[#BDBDBD]">
                          {cart.length === 1
                            ? leadItem.size
                            : cart.map((i) => `${i.size}×${i.quantity}`).join(' · ')}
                        </p>

                        <div className="grid grid-cols-2 gap-4 pt-1.5">
                          <div>
                            <span className="block text-[10px] tracking-[0.16em] uppercase text-[#BDBDBD]">
                              Price
                            </span>
                            <span className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                              {formatMoney(cartSubtotal, activeCurrency)}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[10px] tracking-[0.16em] uppercase text-[#BDBDBD]">
                              Shipping
                            </span>
                            <span className="font-mono text-sm font-bold uppercase text-[#D99A9D] tabular-nums">
                              {freeShippingEnabled
                                ? freeShippingLabel
                                : shippingAmount > 0
                                  ? formatMoney(shippingAmount, activeCurrency)
                                  : 'Standard'}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>

                    {cart.length > 1 && (
                      <div className="border-t border-white/10 pt-2.5 space-y-1 text-[11px] text-[#BDBDBD]">
                        {cart.map((item) => (
                          <div
                            key={`${item.productId}-${item.size}`}
                            className="flex items-center justify-between gap-2"
                          >
                            <span className="truncate">
                              {item.name} ({item.size}) × {item.quantity}
                            </span>
                            <span className="font-mono font-semibold tabular-nums text-[#D99A9D]">
                              {formatMoney(item.price * item.quantity, activeCurrency)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Order Method Segmented Switch */}
                {availableMethods.length > 0 && (
                  <div className="space-y-2">
                    <div
                      role="radiogroup"
                      aria-label="Payment method"
                      className={`grid gap-1 rounded-xl border border-white/20 bg-black p-1 ${
                        availableMethods.length > 1 ? 'grid-cols-2' : 'grid-cols-1'
                      }`}
                    >
                      {availableMethods.map((m) => {
                        const active = selectedMethod === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => {
                              setErrorMsg(null);
                              setPreferredCheckoutMethod(null);
                              setSelectedMethod(m.id);
                            }}
                            className={`flex min-h-[42px] items-center justify-center gap-2 rounded-lg px-3 py-2 text-[11px] tracking-[0.12em] uppercase transition-colors ${
                              active
                                ? 'border border-[#CE777C]/60 bg-[#873D43] font-bold text-white shadow-sm'
                                : 'text-neutral-200 hover:bg-white/5 hover:text-[#D99A9D]'
                            }`}
                          >
                            {m.icon}
                            <span>{m.shortLabel}</span>
                          </button>
                        );
                      })}
                    </div>

                    {activeMethodMeta && (
                      <p className="px-1 text-[11px] text-[#BDBDBD]">
                        <span className="font-medium text-white">{activeMethodMeta.title}:</span>{' '}
                        {activeMethodMeta.subtitle}
                      </p>
                    )}

                    {whatsappNotReady && (
                      <div className="rounded-xl border border-white/20 bg-black/70 p-3 space-y-2.5 text-xs text-neutral-300">
                        <p className="leading-relaxed">
                          {ownerToken
                            ? 'Enter your CRESCENT WhatsApp Business number below to activate WhatsApp ordering immediately:'
                            : 'WhatsApp ordering is awaiting the store WhatsApp number in Admin → Store Settings.'}
                        </p>
                        {ownerToken && (
                          <div className="flex gap-2">
                            <input
                              type="tel"
                              inputMode="tel"
                              value={quickWaInput}
                              onChange={(e) => setQuickWaInput(e.target.value)}
                              placeholder="+212 612 345 678"
                              aria-label="WhatsApp Business Number"
                              className="h-10 flex-1 rounded-lg border border-white/20 bg-[#080808] px-3 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingQuickWa || !quickWaInput.trim()}
                              onClick={() => void handleSaveQuickWhatsApp()}
                              className="h-10 rounded-lg border border-[#B85C62]/75 bg-[#873D43] px-4 text-[11px] font-bold tracking-[0.12em] uppercase text-white transition-colors hover:bg-[#B85C62] disabled:opacity-50"
                            >
                              {savingQuickWa ? 'Saving...' : 'Save'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {availableMethods.length === 0 && (
                  <div className="rounded-xl border border-white/20 bg-black p-3.5 text-xs leading-relaxed text-neutral-300">
                    Online checkout is currently being configured. Card &amp; WhatsApp ordering will be
                    available shortly.
                  </div>
                )}

                {errorMsg && (
                  <div className="rounded-xl border border-white/35 bg-white/10 px-4 py-3 text-xs text-white">
                    {errorMsg}
                  </div>
                )}

                {/* Stacked Dark Rounded-XL Inputs matching Reference Design */}
                <div className="space-y-3">
                  <div>
                    <label htmlFor="checkout-name" className="sr-only">
                      Full Name
                    </label>
                    <input
                      id="checkout-name"
                      type="text"
                      autoComplete="name"
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Full Name"
                      className={MODAL_INPUT_CLASS}
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-phone" className="sr-only">
                      Phone Number
                    </label>
                    <input
                      id="checkout-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      required
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="Phone Number"
                      className={`${MODAL_INPUT_CLASS} font-mono`}
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-email" className="sr-only">
                      Email Address
                    </label>
                    <input
                      id="checkout-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={customerEmail}
                      onChange={(e) => setCustomerEmail(e.target.value)}
                      placeholder="Email Address"
                      className={MODAL_INPUT_CLASS}
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-city" className="sr-only">
                      City
                    </label>
                    <input
                      id="checkout-city"
                      type="text"
                      autoComplete="address-level2"
                      required
                      value={shippingCity}
                      onChange={(e) => setShippingCity(e.target.value)}
                      placeholder="City (Ex: Casablanca, Rabat...)"
                      className={MODAL_INPUT_CLASS}
                    />
                  </div>

                  <div>
                    <label htmlFor="checkout-address" className="sr-only">
                      Delivery Address
                    </label>
                    <input
                      id="checkout-address"
                      type="text"
                      autoComplete="street-address"
                      required={!isWhatsAppSelected}
                      value={shippingAddress}
                      onChange={(e) => setShippingAddress(e.target.value)}
                      placeholder={
                        isWhatsAppSelected
                          ? 'Delivery Address (Optional)'
                          : 'Delivery Address'
                      }
                      className={MODAL_INPUT_CLASS}
                    />
                  </div>

                  {destinationOptions.length === 0 ? (
                    <div className="rounded-xl border border-white/20 bg-black p-3.5 text-xs text-neutral-400">
                      No shipping destinations are enabled yet. Enable at least one destination in Admin
                      → Shipping &amp; Pricing.
                    </div>
                  ) : destinationOptions.length > 1 || shippingCountry === '__CUSTOM__' ? (
                    <div className="space-y-3">
                      <div>
                        <label htmlFor="checkout-country" className="sr-only">
                          Destination Country
                        </label>
                        <select
                          id="checkout-country"
                          required
                          value={shippingCountry}
                          onChange={(e) => setShippingCountry(e.target.value)}
                          className={MODAL_INPUT_CLASS}
                        >
                          {destinationOptions.map((opt) => (
                            <option key={opt.label} value={opt.label}>
                              {opt.label === '__CUSTOM__'
                                ? 'Other supported country'
                                : `Destination: ${opt.label}`}
                            </option>
                          ))}
                        </select>
                      </div>

                      {shippingCountry === '__CUSTOM__' && (
                        <input
                          type="text"
                          required
                          value={customCountryInput}
                          onChange={(e) => setCustomCountryInput(e.target.value)}
                          placeholder="Enter Destination Country"
                          className={MODAL_INPUT_CLASS}
                        />
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Clear Totals & Free Shipping Terms */}
                <div className="rounded-xl border border-white/15 bg-black/90 px-4 py-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Product subtotal</span>
                    <span className="font-mono font-semibold text-[#D99A9D] tabular-nums">
                      {formatMoney(cartSubtotal, activeCurrency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Shipping ({resolvedCountry || 'Morocco'})</span>
                    <span className="font-mono font-semibold uppercase text-[#D99A9D] tabular-nums">
                      {freeShippingEnabled
                        ? freeShippingLabel
                        : shippingAmount > 0
                          ? formatMoney(shippingAmount, activeCurrency)
                          : 'Standard'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Taxes (where applicable)</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(taxAmount, activeCurrency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-white/15 pt-2 text-sm font-bold text-white">
                    <span>Final total</span>
                    <span className="font-mono text-base font-bold text-[#D99A9D] tabular-nums">
                      {formatMoney(orderTotal, activeCurrency)}
                    </span>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={
                    submitting ||
                    availableMethods.length === 0 ||
                    destinationOptions.length === 0 ||
                    !resolvedCountry
                  }
                  className="w-full min-h-[52px] rounded-xl border border-[#B85C62]/75 bg-[#873D43] px-6 py-3.5 text-xs font-bold tracking-[0.18em] uppercase text-white transition-all hover:bg-[#B85C62] active:scale-[0.99] disabled:opacity-50"
                >
                  {submitLabel}
                </button>

                <div className="flex items-start gap-2 pt-0.5 text-[11px] leading-relaxed text-[#BDBDBD]">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D99A9D]" />
                  <p>
                    {freeShippingEnabled
                      ? selectedZone?.duties_included
                        ? `${freeShippingLabel} from Morocco with no hidden CRESCENT fees.`
                        : `${freeShippingLabel} from Morocco. Customs duties & import taxes may apply depending on destination.`
                      : selectedZone?.duties_included
                        ? 'Dispatched from Morocco with transparent store pricing.'
                        : 'Dispatched from Morocco. Customs duties & import taxes may apply depending on destination.'}{' '}
                    {isWhatsAppSelected
                      ? 'WhatsApp orders carry 0 gateway fees.'
                      : 'Exact final total is sent to NardoPay (NardoPay adds its own card processing fee at checkout).'}
                  </p>
                </div>
              </form>
            )}
          </motion.div>
        </div>
      )}

      {isCartOpen && !showCenteredCheckout && (
        <div key="crescent-bag-drawer" className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setIsCartOpen(false)}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
          />

          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-[#B85C62]/35 bg-[#070709]/95 text-white backdrop-blur-lg"
            aria-label="Shopping Bag"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-white/15 px-6 py-5">
              <div>
                <h2 className="font-display text-2xl tracking-wide text-[#D99A9D]">Shopping Bag</h2>
                <p className="text-xs text-[#BDBDBD]">
                  {cart.length} line item{cart.length === 1 ? '' : 's'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCartOpen(false)}
                aria-label="Close shopping bag"
                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/25 text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-6 py-6">
              {cart.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center space-y-5 text-center">
                  <p className="font-display text-2xl text-neutral-300">Your bag is empty.</p>
                  <p className="max-w-xs text-xs leading-relaxed text-neutral-500">
                    Pieces selected from the CRESCENT collection will appear here for checkout.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setIsCartOpen(false);
                      navigate('/store');
                    }}
                    className="min-h-[44px] border border-white/25 px-6 py-2.5 text-xs tracking-[0.16em] uppercase text-white transition-colors hover:bg-white hover:text-black"
                  >
                    Continue Shopping
                  </button>
                </div>
              ) : (
                <div className="space-y-5">
                  {cart.map((item) => (
                    <div
                      key={`${item.productId}-${item.size}`}
                      className="flex gap-4 border-b border-white/10 pb-5"
                    >
                      <div className="h-24 w-20 shrink-0 overflow-hidden border border-white/10 bg-[#141414]">
                        {item.front_image_url ? (
                          <img
                            {...getResponsiveImageProps(item.front_image_url, 'thumb')}
                            width={80}
                            height={96}
                            loading="lazy"
                            decoding="async"
                            alt={item.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                      </div>

                      <div className="flex flex-1 flex-col justify-between">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-medium text-white">{item.name}</h3>
                            <p className="mt-0.5 text-xs text-neutral-400">Size: {item.size}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeFromCart(item.productId, item.size)}
                            aria-label={`Remove ${item.name}`}
                            className="p-1 text-neutral-500 transition-colors hover:text-white"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="flex items-center justify-between pt-3">
                          <div className="inline-flex items-center border border-white/20">
                            <button
                              type="button"
                              onClick={() =>
                                updateCartQty(item.productId, item.size, item.quantity - 1)
                              }
                              aria-label="Decrease quantity"
                              className="flex h-8 w-8 items-center justify-center text-neutral-300 hover:text-white"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-8 text-center font-mono text-xs tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateCartQty(item.productId, item.size, item.quantity + 1)
                              }
                              aria-label="Increase quantity"
                              className="flex h-8 w-8 items-center justify-center text-neutral-300 hover:text-white"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                          </div>
                          <span className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                            {formatMoney(item.price * item.quantity, activeCurrency)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer Summary */}
            {cart.length > 0 && (
              <div className="border-t border-white/15 bg-black/95 px-6 py-5 space-y-4">
                <div className="space-y-1.5 text-sm">
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Product subtotal</span>
                    <span className="font-mono font-semibold text-[#D99A9D] tabular-nums">
                      {formatMoney(cartSubtotal, activeCurrency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Shipping</span>
                    <span className="font-mono font-semibold uppercase text-[#D99A9D] tabular-nums">
                      {freeShippingEnabled
                        ? freeShippingLabel
                        : shippingAmount > 0
                          ? formatMoney(shippingAmount, activeCurrency)
                          : 'Standard'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[#BDBDBD]">
                    <span>Taxes (where applicable)</span>
                    <span className="font-mono tabular-nums">
                      {formatMoney(taxAmount, activeCurrency)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-white/15 pt-2 text-base font-bold text-white">
                    <span>Final total</span>
                    <span className="font-mono text-[#D99A9D] tabular-nums">
                      {formatMoney(orderTotal, activeCurrency)}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setCartStep('checkout')}
                    className="w-full min-h-[48px] rounded-xl border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                  >
                    Proceed to Checkout
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsCartOpen(false)}
                    className="w-full min-h-[44px] rounded-xl border border-white/25 px-6 py-2.5 text-xs tracking-[0.16em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                  >
                    Continue Shopping
                  </button>
                </div>
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
    <ReceiptModal order={receiptOrder} onClose={() => setReceiptOrder(null)} />
  </>
  );
};
