import React, { useEffect, useState } from 'react';
import { Heart, MessageCircle, Minus, Plus, Ruler, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useCrescent } from '../context/CrescentContext';
import { formatMoney } from '../lib/api';
import { getResponsiveImageProps } from '../lib/media';
import { SizeGuideModal } from './SizeGuideModal';

export const ProductDetailOverlay: React.FC = () => {
  const {
    selectedProduct,
    setSelectedProduct,
    addToCart,
    openCheckoutModal,
    isWishlisted,
    toggleWishlist,
    wishlistBusyId,
    navigate,
    settings,
    paymentMethods,
  } = useCrescent();
  const [activeView, setActiveView] = useState<'front' | 'back'>('front');
  const [selectedSize, setSelectedSize] = useState<string>('');
  const [quantity, setQuantity] = useState<number>(1);
  const [addedFeedback, setAddedFeedback] = useState<boolean>(false);
  const [wishlistNotice, setWishlistNotice] = useState<string | null>(null);
  const [showSizeGuide, setShowSizeGuide] = useState<boolean>(false);

  useEffect(() => {
    if (selectedProduct) {
      setActiveView('front');
      setSelectedSize(selectedProduct.sizes[0] || '');
      setQuantity(1);
      setAddedFeedback(false);
      setWishlistNotice(null);
      setShowSizeGuide(false);
    }
  }, [selectedProduct]);

  useEffect(() => {
    if (!selectedProduct) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSizeGuide) {
          setShowSizeGuide(false);
        } else {
          setSelectedProduct(null);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [selectedProduct, setSelectedProduct, showSizeGuide]);

  if (!selectedProduct) return null;

  const hasBack = Boolean(selectedProduct.back_image_url);
  const activeImage =
    activeView === 'back' && hasBack
      ? selectedProduct.back_image_url
      : selectedProduct.front_image_url || selectedProduct.back_image_url;

  const handleAddToCart = () => {
    if (selectedProduct.sold_out || !selectedSize) return;
    addToCart(selectedProduct, selectedSize, quantity);
    setAddedFeedback(true);
    window.setTimeout(() => setAddedFeedback(false), 1800);
  };

  const handlePurchaseNow = () => {
    if (selectedProduct.sold_out || !selectedSize) return;
    addToCart(selectedProduct, selectedSize, quantity);
    setSelectedProduct(null);
    openCheckoutModal(paymentMethods.nardopayConfigured ? 'nardopay' : 'whatsapp');
  };

  const handleOrderViaWhatsApp = () => {
    if (selectedProduct.sold_out || !selectedSize) return;
    addToCart(selectedProduct, selectedSize, quantity);
    setSelectedProduct(null);
    openCheckoutModal('whatsapp');
  };

  const savedInWishlist = isWishlisted(selectedProduct.id);
  const wishlistBusy = wishlistBusyId === selectedProduct.id;

  const handleToggleWishlist = async () => {
    setWishlistNotice(null);
    try {
      const outcome = await toggleWishlist(selectedProduct);
      if (outcome === 'auth_required') {
        setWishlistNotice('Sign in to save this piece to your Favorites.');
      }
    } catch (err) {
      setWishlistNotice(err instanceof Error ? err.message : 'Unable to update Favorites.');
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        key={selectedProduct.id}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.24 }}
        className="fixed inset-0 z-50 overflow-y-auto bg-black/82 backdrop-blur-xl"
        role="dialog"
        aria-modal="true"
        aria-label={selectedProduct.name}
      >
        {/* Top Overlay Bar */}
        <div className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-[#B85C62]/30 bg-black/92 px-4 py-4 sm:px-8 backdrop-blur-md">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3 text-xs tracking-[0.16em] uppercase text-[#BDBDBD]">
            <span className="shrink-0 text-[#D99A9D] font-semibold">{selectedProduct.category}</span>
            <span aria-hidden="true" className="shrink-0 text-neutral-500">·</span>
            <span className="truncate text-white">{selectedProduct.name}</span>
          </div>
          <button
            type="button"
            onClick={() => setSelectedProduct(null)}
            aria-label="Close product detail"
            className="inline-flex min-h-[44px] shrink-0 items-center gap-2 border border-white/30 bg-black px-4 py-2 text-xs tracking-[0.14em] uppercase text-white transition-colors hover:border-[#B85C62] hover:bg-[#873D43] hover:text-white"
          >
            <span>Close</span>
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Full-Screen Product Detail Grid */}
        <motion.div
          initial={{ opacity: 0, y: 24, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.38, ease: [0.16, 1, 0.3, 1] }}
          className="mx-auto grid max-w-7xl grid-cols-1 gap-8 px-4 py-8 sm:px-8 lg:grid-cols-12 lg:gap-12 lg:py-12"
        >
          {/* Left: Large Front & Back Product Photography */}
          <div className="lg:col-span-7 space-y-4">
            <div
              className="relative aspect-[4/5] w-full overflow-hidden border border-white/15 bg-black/95"
              style={{ perspective: '1200px' }}
            >
              {activeImage ? (
                <motion.img
                  key={`${selectedProduct.id}-${activeView}-${activeImage}`}
                  initial={{ opacity: 0, rotateY: activeView === 'back' ? -18 : 18, scale: 0.96 }}
                  animate={{ opacity: 1, rotateY: 0, scale: 1 }}
                  transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
                  {...getResponsiveImageProps(activeImage, 'detail')}
                  width={800}
                  height={1000}
                  decoding="async"
                  fetchPriority="high"
                  alt={`${selectedProduct.name} — ${activeView} view`}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain p-2"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-neutral-500">
                  <span className="font-display text-2xl italic text-[#D99A9D]">CRESCENT</span>
                  <span className="text-xs tracking-widest uppercase">Studio Photography Pending</span>
                </div>
              )}

              {selectedProduct.sold_out && (
                <div className="absolute left-4 top-4 border border-[#CE777C]/60 bg-black/90 px-3 py-1 font-mono text-xs font-semibold tracking-[0.18em] uppercase text-[#D99A9D]">
                  Sold Out
                </div>
              )}
            </div>

            {/* Front / Back Switcher */}
            {(selectedProduct.front_image_url || selectedProduct.back_image_url) && (
              <div className="grid grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setActiveView('front')}
                  className={`group flex items-center gap-3 border bg-black/85 p-2 text-left backdrop-blur-md transition-colors ${
                    activeView === 'front'
                      ? 'border-[#B85C62] bg-[#57282D]/45'
                      : 'border-white/15 hover:border-[#B85C62]/65'
                  }`}
                >
                  <div className="h-16 w-14 shrink-0 overflow-hidden bg-[#0E0E10]">
                    {selectedProduct.front_image_url ? (
                      <img
                        {...getResponsiveImageProps(selectedProduct.front_image_url, 'thumb')}
                        width={56}
                        height={64}
                        loading="lazy"
                        decoding="async"
                        alt={`${selectedProduct.name} front`}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-contain"
                      />
                    ) : null}
                  </div>
                  <span
                    className={`text-xs tracking-[0.16em] uppercase ${
                      activeView === 'front' ? 'font-bold text-[#D99A9D]' : 'text-white'
                    }`}
                  >
                    Front View
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!hasBack}
                  onClick={() => setActiveView('back')}
                  className={`group flex items-center gap-3 border bg-black/85 p-2 text-left backdrop-blur-md transition-colors disabled:opacity-35 ${
                    activeView === 'back'
                      ? 'border-[#B85C62] bg-[#57282D]/45'
                      : 'border-white/15 hover:border-[#B85C62]/65'
                  }`}
                >
                  <div className="h-16 w-14 shrink-0 overflow-hidden bg-[#0E0E10]">
                    {selectedProduct.back_image_url ? (
                      <img
                        {...getResponsiveImageProps(selectedProduct.back_image_url, 'thumb')}
                        width={56}
                        height={64}
                        loading="lazy"
                        decoding="async"
                        alt={`${selectedProduct.name} back`}
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-contain"
                      />
                    ) : null}
                  </div>
                  <span
                    className={`text-xs tracking-[0.16em] uppercase ${
                      activeView === 'back' ? 'font-bold text-[#D99A9D]' : 'text-white'
                    }`}
                  >
                    {hasBack ? 'Back View' : 'No Back Image'}
                  </span>
                </button>
              </div>
            )}
          </div>

          {/* Right: Contiguous Purchase Module */}
          <div className="lg:col-span-5 flex flex-col justify-between">
            <div className="space-y-8 border border-[#B85C62]/30 bg-[#070709]/92 p-6 backdrop-blur-md sm:p-8">
              <div className="space-y-3 border-b border-white/15 pb-6">
                <div className="flex items-center gap-2 text-xs tracking-[0.16em] uppercase text-[#BDBDBD]">
                  <span>{selectedProduct.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className={selectedProduct.sold_out ? 'text-[#CE777C]' : 'text-[#D99A9D]'}>
                    {selectedProduct.sold_out ? 'Archived / Sold Out' : 'Available'}
                  </span>
                </div>
                <h1 className="font-display text-3xl sm:text-4xl font-semibold tracking-wide text-white text-balance">
                  {selectedProduct.name}
                </h1>
                {(() => {
                  const hasDiscount =
                    Boolean(selectedProduct.show_compare_at_price) &&
                    typeof selectedProduct.compare_at_price === 'number' &&
                    selectedProduct.compare_at_price > selectedProduct.price &&
                    selectedProduct.compare_at_price > 0;
                  const discountPct = hasDiscount
                    ? Math.round(
                        ((selectedProduct.compare_at_price! - selectedProduct.price) /
                          selectedProduct.compare_at_price!) *
                          100
                      )
                    : 0;
                  const showBadge = hasDiscount && discountPct >= 1;

                  return (
                    <div className="flex flex-wrap items-center gap-3">
                      <p className="font-mono text-2xl font-bold text-[#D99A9D] tabular-nums">
                        {formatMoney(selectedProduct.price, selectedProduct.currency)}
                      </p>
                      {showBadge && (
                        <>
                          <span className="font-mono text-sm text-[#BDBDBD] line-through tabular-nums">
                            {formatMoney(selectedProduct.compare_at_price!, selectedProduct.currency)}
                          </span>
                          <span className="bg-[#D99A9D] px-2 py-0.5 font-mono text-[10px] font-bold tracking-[0.14em] uppercase text-[#0B0607] tabular-nums">
                            -{discountPct}%
                          </span>
                        </>
                      )}
                      {settings.free_shipping_enabled && (
                        <span className="border border-white/25 bg-black px-2.5 py-0.5 font-mono text-[10px] tracking-[0.16em] uppercase text-[#BDBDBD]">
                          {settings.free_shipping_label || 'FREE SHIPPING'}
                        </span>
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* Description */}
              {selectedProduct.description && (
                <div className="space-y-2">
                  <h2 className="text-xs font-semibold tracking-[0.16em] uppercase text-white">
                    Garment Notes
                  </h2>
                  <p className="whitespace-pre-line text-sm leading-relaxed text-[#BDBDBD]">
                    {selectedProduct.description}
                  </p>
                </div>
              )}

              {/* Size Selector */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs tracking-[0.16em] uppercase">
                  <span className="text-[#BDBDBD]">Select Size</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setShowSizeGuide(true)}
                      className="inline-flex items-center gap-1.5 border border-white/25 bg-black px-2.5 py-1 text-[10px] font-semibold tracking-[0.16em] uppercase text-white transition-colors hover:border-white hover:bg-white hover:text-black"
                    >
                      <Ruler className="h-3 w-3" />
                      <span>SIZE GUIDE</span>
                    </button>
                    <span className="font-mono font-bold text-[#D99A9D]">{selectedSize}</span>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  {selectedProduct.sizes.map((size) => (
                    <button
                      key={size}
                      type="button"
                      disabled={selectedProduct.sold_out}
                      onClick={() => setSelectedSize(size)}
                      className={`min-h-[44px] border font-mono text-xs uppercase transition-colors disabled:opacity-40 ${
                        selectedSize === size
                          ? 'border-[#CE777C] bg-[#873D43] text-white font-bold'
                          : 'border-white/25 bg-black text-white hover:border-[#B85C62] hover:text-[#D99A9D]'
                      }`}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              </div>

              {/* Quantity Selector */}
              <div className="space-y-3">
                <span className="block text-xs tracking-[0.16em] uppercase text-[#BDBDBD]">Quantity</span>
                <div className="inline-flex items-center border border-white/25 bg-black">
                  <button
                    type="button"
                    disabled={selectedProduct.sold_out || quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    aria-label="Decrease quantity"
                    className="flex h-11 w-11 items-center justify-center text-white transition-colors hover:text-[#D99A9D] disabled:opacity-35"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-12 text-center font-mono text-sm font-bold text-white tabular-nums">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    disabled={selectedProduct.sold_out || quantity >= 20}
                    onClick={() => setQuantity((q) => Math.min(20, q + 1))}
                    aria-label="Increase quantity"
                    className="flex h-11 w-11 items-center justify-center text-white transition-colors hover:text-[#D99A9D] disabled:opacity-35"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Primary Purchase Actions */}
              <div className="space-y-3 pt-2">
                <button
                  type="button"
                  disabled={selectedProduct.sold_out || !selectedSize}
                  onClick={handleAddToCart}
                  className="w-full min-h-[48px] border border-[#B85C62]/75 bg-black px-6 py-3 text-xs font-bold tracking-[0.18em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {selectedProduct.sold_out
                    ? 'Sold Out'
                    : addedFeedback
                      ? 'Added to Bag'
                      : 'Add to Bag'}
                </button>

                <button
                  type="button"
                  disabled={selectedProduct.sold_out || !selectedSize}
                  onClick={handlePurchaseNow}
                  className="w-full min-h-[48px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-3 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:border-[#CE777C] hover:bg-[#B85C62] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {selectedProduct.sold_out ? 'Unavailable' : 'Purchase Now'}
                </button>

                {!selectedProduct.sold_out && settings.whatsapp_ordering_enabled && (
                  <button
                    type="button"
                    disabled={!selectedSize}
                    onClick={handleOrderViaWhatsApp}
                    className="inline-flex w-full min-h-[46px] items-center justify-center gap-2 border border-[#B85C62]/65 bg-[#57282D]/60 px-6 py-2.5 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:border-[#CE777C] hover:bg-[#873D43] disabled:opacity-40"
                  >
                    <MessageCircle className="h-4 w-4 text-[#D99A9D]" />
                    <span>Order via WhatsApp</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={wishlistBusy}
                  onClick={() => void handleToggleWishlist()}
                  aria-pressed={savedInWishlist}
                  className={`inline-flex w-full min-h-[44px] items-center justify-center gap-2 border px-6 py-2.5 text-xs tracking-[0.18em] uppercase transition-colors disabled:opacity-50 ${
                    savedInWishlist
                      ? 'border-[#B85C62] bg-[#57282D]/50 text-[#D99A9D]'
                      : 'border-white/25 bg-black text-white hover:border-[#B85C62] hover:text-[#D99A9D]'
                  }`}
                >
                  <Heart className={`h-3.5 w-3.5 ${savedInWishlist ? 'fill-[#D99A9D] text-[#D99A9D]' : ''}`} />
                  <span>
                    {wishlistBusy
                      ? 'Updating...'
                      : savedInWishlist
                        ? 'Saved in Favorites'
                        : 'Save to Favorites'}
                  </span>
                </button>

                {wishlistNotice && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border border-[#B85C62]/40 bg-black p-3 text-xs text-[#BDBDBD]">
                    <span>{wishlistNotice}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedProduct(null);
                        navigate('/account');
                      }}
                      className="bg-[#873D43] px-3 py-1.5 text-[11px] font-bold tracking-[0.14em] uppercase text-white hover:bg-[#B85C62]"
                    >
                      Sign In
                    </button>
                  </div>
                )}

                <p className="pt-1 text-center text-xs text-[#BDBDBD]">
                  {settings.free_shipping_enabled
                    ? `${settings.free_shipping_label || 'FREE SHIPPING'} · `
                    : ''}
                  {settings.whatsapp_ordering_enabled
                    ? 'NardoPay Card Checkout & WhatsApp Ordering'
                    : 'Encrypted Card Payment via NardoPay'}
                </p>
                <p className="text-center text-[11px] leading-relaxed text-[#BDBDBD]/75">
                  Ships from Morocco. Customs duties &amp; import taxes may apply depending on destination.
                </p>
              </div>
            </div>
          </div>
        </motion.div>
      </motion.div>

      <SizeGuideModal
        open={showSizeGuide}
        productName={selectedProduct.name}
        sizeGuide={selectedProduct.size_guide}
        onClose={() => setShowSizeGuide(false)}
      />
    </AnimatePresence>
  );
};
