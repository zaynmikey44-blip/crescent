import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Heart, Search, SlidersHorizontal, X } from 'lucide-react';
import { AtmosphericCanvas } from '../components/AtmosphericCanvas';
import { StoreFooter } from '../components/StoreFooter';
import { StoreHeader } from '../components/StoreHeader';
import { useCrescent } from '../context/CrescentContext';
import { formatMoney } from '../lib/api';
import { getResponsiveImageProps } from '../lib/media';
import {
  COLLECTION_SEO_CATALOG,
  extractCollectionFromLocation,
  findCollectionPreset,
  slugifyCollection,
} from '../lib/seo';

const CrescentBoutique3D = lazy(() =>
  import('../components/boutique/CrescentBoutique3D').then((m) => ({
    default: m.CrescentBoutique3D,
  }))
);

function canPlay3DIntro(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency <= 2
  ) {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

type SortOption = 'featured' | 'price_asc' | 'price_desc' | 'newest';
type AvailabilityFilter = 'all' | 'in_stock' | 'sold_out' | 'saved';

export const StorefrontPage: React.FC = () => {
  const {
    route,
    routeSearch,
    products,
    productsLoading,
    settings,
    hiddenCategories,
    selectedProduct,
    setSelectedProduct,
    navigate,
    customerToken,
    wishlistIds,
    wishlistBusyId,
    isWishlisted,
    toggleWishlist,
    pendingSearchFocus,
    setPendingSearchFocus,
    consumePendingBoutiqueIntro,
  } = useCrescent();

  const [introActive, setIntroActive] = useState<boolean>(() => {
    const requestedEnter =
      consumePendingBoutiqueIntro() ||
      (typeof window !== 'undefined' && new URLSearchParams(routeSearch).get('enter') === '1');
    return (
      requestedEnter &&
      !pendingSearchFocus &&
      !extractCollectionFromLocation(route, routeSearch) &&
      !route.startsWith('/store/product/') &&
      canPlay3DIntro()
    );
  });
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [availability, setAvailability] = useState<AvailabilityFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('featured');
  const [wishlistNotice, setWishlistNotice] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onToggleSearch = () => {
      setIntroActive(false);
      window.requestAnimationFrame(() => {
        searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        searchInputRef.current?.focus();
      });
    };
    window.addEventListener('crescent:toggle-search', onToggleSearch);
    return () => window.removeEventListener('crescent:toggle-search', onToggleSearch);
  }, []);

  useEffect(() => {
    if (!pendingSearchFocus) return;
    setIntroActive(false);
    setPendingSearchFocus(false);
    const timer = window.setTimeout(() => {
      searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      searchInputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(timer);
  }, [pendingSearchFocus, setPendingSearchFocus]);

  const hiddenCategorySet = useMemo(() => {
    const set = new Set<string>();
    for (const raw of hiddenCategories) {
      const slug = findCollectionPreset(raw)?.slug || slugifyCollection(raw);
      if (slug) set.add(slug);
    }
    return set;
  }, [hiddenCategories]);

  const visibleCatalogProducts = useMemo(() => {
    if (hiddenCategorySet.size === 0) return products;
    return products.filter((p) => {
      const pSlug = findCollectionPreset(p.category)?.slug || slugifyCollection(p.category);
      return !hiddenCategorySet.has(pSlug);
    });
  }, [products, hiddenCategorySet]);

  const categories = useMemo(() => {
    const presetNames = COLLECTION_SEO_CATALOG.map((c) => c.name);
    const productCats = visibleCatalogProducts.map((p) => p.category.trim()).filter(Boolean);
    const seen = new Set<string>();
    const combined: string[] = [];
    for (const cat of [...productCats, ...presetNames]) {
      const slug = slugifyCollection(cat);
      const preset = findCollectionPreset(cat);
      const canonicalSlug = preset?.slug || slug;
      if (!canonicalSlug || seen.has(canonicalSlug) || hiddenCategorySet.has(canonicalSlug)) continue;
      seen.add(canonicalSlug);
      combined.push(preset?.name || cat);
    }
    return combined;
  }, [visibleCatalogProducts, hiddenCategorySet]);

  const urlCollection = useMemo(
    () => extractCollectionFromLocation(route, routeSearch),
    [route, routeSearch]
  );

  useEffect(() => {
    if (!urlCollection) {
      setSelectedCategory('all');
      return;
    }
    const preset = findCollectionPreset(urlCollection);
    const canonicalSlug = preset?.slug || slugifyCollection(urlCollection);
    if (hiddenCategorySet.has(canonicalSlug)) {
      setSelectedCategory('all');
      return;
    }
    if (preset) {
      setSelectedCategory(preset.name);
      return;
    }
    const matched = categories.find(
      (c) => slugifyCollection(c) === slugifyCollection(urlCollection)
    );
    setSelectedCategory(matched || urlCollection);
  }, [urlCollection, categories, hiddenCategorySet]);

  const selectCollection = (category: string) => {
    setSelectedCategory(category);
    if (category === 'all') {
      navigate('/store');
      return;
    }
    const preset = findCollectionPreset(category);
    const slug = preset?.slug || slugifyCollection(category);
    navigate(`/store/collection/${encodeURIComponent(slug)}`);
  };

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const selectedPreset =
      selectedCategory !== 'all' ? findCollectionPreset(selectedCategory) : null;
    const selectedSlug = slugifyCollection(selectedCategory);

    let list = visibleCatalogProducts.filter((p) => {
      if (selectedCategory !== 'all') {
        const pSlug = slugifyCollection(p.category);
        const matchesExact = pSlug === selectedSlug;
        const matchesPreset =
          selectedPreset !== null &&
          (selectedPreset.slug === pSlug || selectedPreset.aliases.includes(pSlug));
        if (!matchesExact && !matchesPreset) {
          return false;
        }
      }
      if (availability === 'in_stock' && p.sold_out) return false;
      if (availability === 'sold_out' && !p.sold_out) return false;
      if (availability === 'saved' && !wishlistIds.includes(p.id)) return false;
      if (q) {
        const terms = q.split(/\s+/).filter(Boolean);
        const hay = `${p.name} ${p.category} ${p.description} ${p.sizes.join(' ')}`.toLowerCase();
        if (!terms.every((term) => hay.includes(term))) return false;
      }
      return true;
    });

    if (sortBy === 'price_asc') {
      list = [...list].sort((a, b) => a.price - b.price);
    } else if (sortBy === 'price_desc') {
      list = [...list].sort((a, b) => b.price - a.price);
    } else if (sortBy === 'newest') {
      list = [...list].sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    }
    return list;
  }, [visibleCatalogProducts, selectedCategory, availability, sortBy, searchQuery, wishlistIds]);

  const hasActiveFilters =
    selectedCategory !== 'all' ||
    availability !== 'all' ||
    sortBy !== 'featured' ||
    searchQuery.trim().length > 0;

  const resetFilters = () => {
    selectCollection('all');
    setAvailability('all');
    setSortBy('featured');
    setSearchQuery('');
  };

  const handleWishlistClick = async (e: React.MouseEvent, product: (typeof products)[number]) => {
    e.stopPropagation();
    setWishlistNotice(null);
    try {
      const outcome = await toggleWishlist(product);
      if (outcome === 'auth_required') {
        setWishlistNotice('Sign in to your CRESCENT account to save pieces to your Favorites.');
      }
    } catch (err) {
      setWishlistNotice(err instanceof Error ? err.message : 'Unable to update Favorites.');
    }
  };

  return (
    <div className="relative flex min-h-screen flex-col overflow-x-hidden bg-transparent text-white">
      <AtmosphericCanvas intensity="subtle" />
      <StoreHeader />

      {settings.announcement_text && (
        <div className="relative z-10 border-b border-[#B85C62]/35 bg-black/90 px-4 py-2 text-center text-[11px] font-medium tracking-[0.18em] uppercase text-[#D99A9D] backdrop-blur-md">
          {settings.announcement_text}
        </div>
      )}

      <main className="relative z-10 flex-1 bg-transparent">
          <>
            {/* Pure 3D Boutique Intro (Outside -> Inside Flagship -> Fades out & removes completely) */}
            {introActive && (
              <Suspense
                fallback={
                  <div className="h-[58vh] min-h-[420px] w-full bg-black" aria-hidden="true" />
                }
              >
                <CrescentBoutique3D
                  products={visibleCatalogProducts}
                  selectedProductId={selectedProduct?.id ?? null}
                  onSelectProduct={setSelectedProduct}
                  onSwitchToGrid={() => setIntroActive(false)}
                  introMode
                  onIntroComplete={() => setIntroActive(false)}
                />
              </Suspense>
            )}

            {/* CRESCENT Streetwear Catalog over Military B&W Camo */}
            <section id="shop-collection" className="mx-auto max-w-7xl px-4 py-6 sm:px-8 sm:py-10">
              <div className="mb-6 border border-[#B85C62]/25 bg-black/82 px-4 py-4 backdrop-blur-md sm:px-6 sm:py-5">
                <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                  <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-wide text-[#D99A9D]">
                    CRESCENT —{' '}
                    {selectedCategory === 'all' ? 'All Pieces Collection' : selectedCategory}
                  </h1>
                  <span className="font-mono text-xs text-[#BDBDBD] tabular-nums">
                    {filteredProducts.length} {filteredProducts.length === 1 ? 'product' : 'products'}
                  </span>
                </div>

                {/* Indexable Collection Navigation Bar */}
                <nav
                  aria-label="Clothing Collections"
                  className="mb-5 flex items-center gap-5 overflow-x-auto border-b border-white/10 pb-3 text-[11px] tracking-[0.18em] uppercase"
                >
                  <a
                    href="/store"
                    onClick={(e) => {
                      e.preventDefault();
                      selectCollection('all');
                    }}
                    className={`whitespace-nowrap transition-colors ${
                      selectedCategory === 'all'
                        ? 'text-[#D99A9D] font-bold border-b border-[#B85C62] pb-0.5'
                        : 'text-white/85 hover:text-[#CE777C]'
                    }`}
                  >
                    All Pieces
                  </a>
                  {categories.map((cat) => {
                    const preset = findCollectionPreset(cat);
                    const slug = preset?.slug || slugifyCollection(cat);
                    const isActive =
                      selectedCategory !== 'all' &&
                      (slugifyCollection(selectedCategory) === slug ||
                        selectedCategory.toLowerCase() === cat.toLowerCase());
                    return (
                      <a
                        key={cat}
                        href={`/store/collection/${encodeURIComponent(slug)}`}
                        onClick={(e) => {
                          e.preventDefault();
                          selectCollection(cat);
                        }}
                        className={`whitespace-nowrap transition-colors ${
                          isActive
                            ? 'text-[#D99A9D] font-bold border-b border-[#B85C62] pb-0.5'
                            : 'text-white/85 hover:text-[#CE777C]'
                        }`}
                      >
                        {cat}
                      </a>
                    );
                  })}
                </nav>

                {/* Filter and Sort Bar */}
                <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setFilterDrawerOpen((v) => !v)}
                      aria-expanded={filterDrawerOpen}
                      className="inline-flex min-h-[38px] items-center gap-2.5 border border-white/25 bg-black/80 px-3.5 py-1.5 text-xs font-medium tracking-[0.12em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                    >
                      <SlidersHorizontal className="h-3.5 w-3.5 text-[#CE777C]" />
                      <span>Filter and sort</span>
                      {hasActiveFilters && (
                        <span className="font-mono text-[11px] text-[#D99A9D]">· Active</span>
                      )}
                    </button>

                    {!introActive && (
                      <button
                        type="button"
                        onClick={() => setIntroActive(true)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 border border-white/25 bg-black/80 px-3.5 py-1.5 text-[11px] tracking-[0.12em] uppercase text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
                      >
                        <Box className="h-3.5 w-3.5 text-[#CE777C]" />
                        <span>3D Flagship</span>
                      </button>
                    )}

                    {customerToken && (
                      <button
                        type="button"
                        onClick={() =>
                          setAvailability((prev) => (prev === 'saved' ? 'all' : 'saved'))
                        }
                        className={`inline-flex min-h-[38px] items-center gap-1.5 border px-3.5 py-1.5 text-[11px] tracking-[0.12em] uppercase transition-colors ${
                          availability === 'saved'
                            ? 'border-[#CE777C] bg-[#873D43] text-white font-bold'
                            : 'border-white/25 bg-black/80 text-white hover:border-[#B85C62] hover:text-[#D99A9D]'
                        }`}
                      >
                        <Heart className={`h-3 w-3 ${availability === 'saved' ? 'fill-white' : ''}`} />
                        <span>Favorites ({wishlistIds.length})</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Storefront Keyword & Category Search Bar */}
                <div
                  role="search"
                  aria-label="Search storefront products"
                  className="flex flex-col gap-2 sm:flex-row sm:items-stretch"
                >
                  <div className="relative flex flex-1 items-center border border-white/20 bg-black/90 transition-colors focus-within:border-[#B85C62]">
                    <Search className="pointer-events-none ml-3.5 h-4 w-4 shrink-0 text-[#BDBDBD]" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search by keyword or category (e.g. hoodie, denim, jacket)..."
                      aria-label="Search products by keyword"
                      className="h-11 w-full bg-transparent px-3 text-base sm:text-sm text-white placeholder:text-neutral-500 focus:outline-none"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchQuery('');
                          searchInputRef.current?.focus();
                        }}
                        aria-label="Clear search query"
                        className="mr-1.5 flex h-8 w-8 shrink-0 items-center justify-center text-[#BDBDBD] transition-colors hover:text-[#D99A9D]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-stretch gap-2">
                    <select
                      aria-label="Filter products by category"
                      value={selectedCategory}
                      onChange={(e) => selectCollection(e.target.value)}
                      className="h-11 flex-1 sm:flex-none sm:min-w-[180px] border border-white/20 bg-black/90 px-3.5 text-xs tracking-[0.12em] uppercase text-white focus:border-[#B85C62] focus:outline-none"
                    >
                      <option value="all">All Categories</option>
                      {categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                      {selectedCategory !== 'all' &&
                        !categories.includes(selectedCategory) &&
                        !hiddenCategorySet.has(
                          findCollectionPreset(selectedCategory)?.slug ||
                            slugifyCollection(selectedCategory)
                        ) && <option value={selectedCategory}>{selectedCategory}</option>}
                    </select>

                    {hasActiveFilters && (
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="h-11 shrink-0 border border-[#B85C62]/65 bg-black px-4 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] transition-colors hover:border-[#CE777C] hover:bg-[#873D43] hover:text-white"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Expandable Filter & Sort Controls */}
              {filterDrawerOpen && (
                <div className="mb-8 border border-[#B85C62]/30 bg-black/88 p-4 backdrop-blur-md sm:p-5 space-y-5">
                  <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
                    <div className="space-y-2">
                      <span className="block text-[11px] font-semibold tracking-[0.16em] uppercase text-[#D99A9D]">
                        Category
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => selectCollection('all')}
                          className={`px-3 py-1.5 text-[11px] tracking-[0.12em] uppercase border transition-colors ${
                            selectedCategory === 'all'
                              ? 'border-[#CE777C] bg-[#873D43] text-white font-bold'
                              : 'border-white/20 bg-black/80 text-white hover:border-[#B85C62]/70'
                          }`}
                        >
                          All
                        </button>
                        {categories.map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => selectCollection(cat)}
                            className={`px-3 py-1.5 text-[11px] tracking-[0.12em] uppercase border transition-colors ${
                              slugifyCollection(selectedCategory) === slugifyCollection(cat)
                                ? 'border-[#CE777C] bg-[#873D43] text-white font-bold'
                                : 'border-white/20 bg-black/80 text-white hover:border-[#B85C62]/70'
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <span className="block text-[11px] font-semibold tracking-[0.16em] uppercase text-[#D99A9D]">
                        Availability
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            { id: 'all', label: 'All' },
                            { id: 'in_stock', label: 'In Stock' },
                            { id: 'sold_out', label: 'Sold Out' },
                            ...(customerToken ? [{ id: 'saved', label: 'Favorites' }] : []),
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAvailability(opt.id as AvailabilityFilter)}
                            className={`px-3 py-1.5 text-[11px] tracking-[0.12em] uppercase border transition-colors ${
                              availability === opt.id
                                ? 'border-[#CE777C] bg-[#873D43] text-white font-bold'
                                : 'border-white/20 bg-black/80 text-white hover:border-[#B85C62]/70'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label
                        htmlFor="store-sort-select"
                        className="block text-[11px] font-semibold tracking-[0.16em] uppercase text-[#D99A9D]"
                      >
                        Sort By
                      </label>
                      <select
                        id="store-sort-select"
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as SortOption)}
                        className="h-10 w-full border border-white/25 bg-black px-3 text-xs uppercase tracking-[0.1em] text-white focus:border-[#B85C62] focus:outline-none"
                      >
                        <option value="featured">Featured</option>
                        <option value="price_asc">Price: Low to High</option>
                        <option value="price_desc">Price: High to Low</option>
                        <option value="newest">Newest Arrivals</option>
                      </select>
                    </div>
                  </div>

                  {hasActiveFilters && (
                    <div className="flex justify-end border-t border-white/10 pt-3">
                      <button
                        type="button"
                        onClick={resetFilters}
                        className="text-xs tracking-[0.14em] uppercase text-[#D99A9D] underline underline-offset-4 hover:text-white"
                      >
                        Clear all filters
                      </button>
                    </div>
                  )}
                </div>
              )}

              {wishlistNotice && (
                <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border border-[#B85C62]/45 bg-black/90 px-4 py-3 text-xs text-[#BDBDBD] backdrop-blur-md">
                  <span>{wishlistNotice}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('/account')}
                      className="border border-[#B85C62]/75 bg-[#873D43] px-4 py-1.5 text-[11px] font-bold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                    >
                      Sign In to Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setWishlistNotice(null)}
                      className="border border-white/25 px-3 py-1.5 text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD] hover:border-white hover:text-white"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {productsLoading ? (
                <div className="grid grid-cols-2 gap-x-4 gap-y-9 sm:gap-x-6 sm:gap-y-12 md:grid-cols-3 lg:grid-cols-4">
                  {[1, 2, 3, 4].map((idx) => (
                    <div key={idx} className="space-y-3 border border-white/10 bg-black/80 p-3">
                      <div className="aspect-[4/5] w-full animate-pulse bg-[#0E0E10]" />
                      <div className="h-3.5 w-3/4 animate-pulse bg-[#1A1A1D]" />
                      <div className="h-3.5 w-1/2 animate-pulse bg-[#1A1A1D]" />
                    </div>
                  ))}
                </div>
              ) : visibleCatalogProducts.length === 0 ? (
                <div className="flex flex-col items-center justify-center border border-[#B85C62]/30 bg-black/88 px-6 py-24 text-center backdrop-blur-md">
                  <p className="text-xs font-semibold tracking-[0.22em] uppercase text-[#BDBDBD]">Archive Empty</p>
                  <h2 className="mt-3 font-display text-3xl sm:text-4xl text-[#D99A9D] text-balance">
                    No garments released yet.
                  </h2>
                  <p className="mt-3 max-w-md text-sm leading-relaxed text-[#BDBDBD]">
                    The inaugural CRESCENT drop is currently in preparation. Pieces added by the studio will appear here
                    for direct purchase as soon as they go live.
                  </p>
                  <button
                    type="button"
                    onClick={() => navigate('/')}
                    className="mt-8 min-h-[44px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-2.5 text-xs font-bold tracking-[0.18em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                  >
                    Return to Homepage
                  </button>
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="flex flex-col items-center justify-center border border-[#B85C62]/30 bg-black/88 px-6 py-20 text-center backdrop-blur-md">
                  <h2 className="font-display text-2xl text-[#D99A9D]">No matching pieces found.</h2>
                  <p className="mt-2 max-w-md text-xs leading-relaxed text-[#BDBDBD]">
                    Adjust your category, availability, or search criteria to view available pieces.
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mt-6 min-h-[42px] border border-[#B85C62]/75 bg-[#873D43] px-6 py-2 text-xs font-bold tracking-[0.16em] uppercase text-white transition-colors hover:bg-[#B85C62]"
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-x-4 gap-y-9 sm:gap-x-6 sm:gap-y-12 md:grid-cols-3 lg:grid-cols-4">
                  {filteredProducts.map((product, idx) => {
                    const isHovered = hoveredId === product.id;
                    const saved = isWishlisted(product.id);
                    const busy = wishlistBusyId === product.id;
                    const displayImg =
                      isHovered && product.back_image_url
                        ? product.back_image_url
                        : product.front_image_url || product.back_image_url;

                    const hasDiscount =
                      Boolean(product.show_compare_at_price) &&
                      typeof product.compare_at_price === 'number' &&
                      product.compare_at_price > product.price &&
                      product.compare_at_price > 0;
                    const discountPct = hasDiscount
                      ? Math.round(
                          ((product.compare_at_price! - product.price) /
                            product.compare_at_price!) *
                            100
                        )
                      : 0;
                    const showBadge = hasDiscount && discountPct >= 1;

                    return (
                      <article
                        key={product.id}
                        className={`group relative border border-white/15 bg-black/85 backdrop-blur-md transition-colors hover:border-[#B85C62]/75${
                          idx >= 4 ? ' crescent-card-lazy' : ''
                        }`}
                      >
                        <button
                          type="button"
                          disabled={busy}
                          onClick={(e) => void handleWishlistClick(e, product)}
                          title={saved ? 'Saved in Favorites' : 'Save to Favorites'}
                          aria-label={
                            saved
                              ? `Remove ${product.name} from Favorites`
                              : `Save ${product.name} to Favorites`
                          }
                          aria-pressed={saved}
                          className={`absolute right-2 top-2 z-10 flex h-8 w-8 items-center justify-center border transition-colors disabled:opacity-50 ${
                            saved
                              ? 'border-[#B85C62] bg-black/90 text-[#D99A9D]'
                              : 'border-white/25 bg-black/75 text-white hover:border-[#B85C62] hover:text-[#D99A9D]'
                          }`}
                        >
                          <Heart className={`h-4 w-4 ${saved ? 'fill-[#D99A9D] text-[#D99A9D]' : ''}`} />
                        </button>

                        <a
                          href={`/store/product/${encodeURIComponent(product.slug || product.id)}`}
                          onClick={(e) => {
                            e.preventDefault();
                            setSelectedProduct(product);
                          }}
                          onMouseEnter={() => {
                            if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
                              setHoveredId(product.id);
                            }
                          }}
                          onMouseLeave={() => setHoveredId(null)}
                          className="block w-full text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#B85C62]"
                        >
                          <div className="relative aspect-[4/5] w-full overflow-hidden bg-black">
                            {displayImg ? (
                              <img
                                {...getResponsiveImageProps(displayImg, 'card')}
                                width={800}
                                height={1000}
                                loading={idx < 4 ? 'eager' : 'lazy'}
                                fetchPriority={idx < 2 ? 'high' : 'auto'}
                                decoding="async"
                                alt={product.name}
                                referrerPolicy="no-referrer"
                                className="h-full w-full object-contain transition-transform duration-500 group-hover:scale-[1.03]"
                              />
                            ) : (
                              <div className="flex h-full w-full items-center justify-center border-b border-white/10 text-[11px] tracking-widest uppercase text-neutral-500">
                                {product.name}
                              </div>
                            )}
                            {showBadge && !product.sold_out && (
                              <span className="absolute left-2 top-2 bg-[#D99A9D] px-2 py-0.5 font-mono text-[10px] font-bold tracking-[0.12em] uppercase text-[#0B0607] tabular-nums">
                                -{discountPct}%
                              </span>
                            )}
                            {product.sold_out && (
                              <span className="absolute bottom-3 left-2 border border-[#CE777C]/60 bg-black/90 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D]">
                                Sold out
                              </span>
                            )}
                          </div>

                          <div className="space-y-1.5 border-t border-white/10 bg-[#070709]/92 p-3">
                            <h2 className="text-[11px] sm:text-xs font-medium tracking-[0.06em] uppercase text-white leading-snug line-clamp-2 transition-colors group-hover:text-[#D99A9D]">
                              {product.name}
                            </h2>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <p className="font-mono text-sm font-bold text-[#D99A9D] tabular-nums">
                                {formatMoney(product.price, product.currency)}
                              </p>
                              {showBadge && (
                                <span className="font-mono text-xs text-[#BDBDBD] line-through tabular-nums">
                                  {formatMoney(product.compare_at_price!, product.currency)}
                                </span>
                              )}
                            </div>
                            {settings.free_shipping_enabled && (
                              <p className="text-[10px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                                {settings.free_shipping_label || 'Free Shipping'}
                              </p>
                            )}
                          </div>
                        </a>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </>
      </main>

      <StoreFooter />
    </div>
  );
};
