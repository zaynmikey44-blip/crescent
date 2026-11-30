import type { Product, StoreSettings } from '../types/crescent.ts';

export interface CollectionSeoPreset {
  slug: string;
  name: string;
  aliases: string[];
  title: string;
  description: string;
  keywords: string;
  defaultImage: string;
}

export interface ResolvedSeoMetadata {
  title: string;
  description: string;
  keywords: string;
  ogType: 'website' | 'product';
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  ogSiteName: string;
  canonicalUrl: string;
  robots: string;
  jsonLd: Record<string, unknown>;
}

export const SITE_NAME = 'CRESCENT';
export const CANONICAL_BASE_URL = 'https://crescentclub.ai.studio';
export const INSTAGRAM_URL = 'https://www.instagram.com/crescentclub12/';
export const DEFAULT_OG_IMAGE = '/og-crescent.png';
export const OFFICIAL_OG_TITLE = 'CRESCENT | Moroccan Streetwear Brand';
export const OFFICIAL_OG_DESCRIPTION =
  'CRESCENT is a Moroccan streetwear brand focused on exclusive clothing, contemporary street culture and limited drops.';
export const OFFICIAL_SEO_KEYWORDS =
  'CRESCENT, Moroccan streetwear, Moroccan streetwear brand, Morocco clothing brand, Casablanca streetwear, limited drops, contemporary street culture, streetwear clothing';

export function inferImageMimeType(imageUrl: string): string {
  const lower = imageUrl.split('?')[0].toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

export function slugifyCollection(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const COLLECTION_SEO_CATALOG: CollectionSeoPreset[] = [
  {
    slug: 'hoodies',
    name: 'Hoodies',
    aliases: ['hoodies', 'hoodie', 'zip-ups', 'zipups', 'sweatshirts', 'crewnecks', 'crewneck'],
    title: 'Hoodies | CRESCENT Moroccan Streetwear',
    description:
      'Shop CRESCENT hoodies and zip-ups from our Moroccan streetwear drops. Limited-edition heavyweight cuts built for contemporary street culture.',
    keywords: `CRESCENT hoodies, Moroccan streetwear hoodies, limited drop hoodies, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
  {
    slug: 'denim',
    name: 'Denim',
    aliases: ['denim', 'jeans', 'pants', 'bottoms', 'trousers'],
    title: 'Denim | CRESCENT Moroccan Streetwear',
    description:
      'Explore CRESCENT denim and streetwear trousers crafted in limited Moroccan drops with distinctive contemporary cuts and detailing.',
    keywords: `CRESCENT denim, Moroccan streetwear jeans, distressed denim Morocco, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
  {
    slug: 'jerseys',
    name: 'Jerseys',
    aliases: ['jerseys', 'jersey', 'archive-jerseys', 'football-jerseys'],
    title: 'Jerseys | CRESCENT Moroccan Streetwear',
    description:
      'Discover CRESCENT streetwear jerseys blending Moroccan street culture with exclusive limited-drop design.',
    keywords: `CRESCENT jerseys, Moroccan streetwear jerseys, street culture jerseys, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
  {
    slug: 't-shirts',
    name: 'T-Shirts',
    aliases: ['t-shirts', 'tshirts', 'tees', 'tee', 'tops', 'shirts'],
    title: 'T-Shirts | CRESCENT Moroccan Streetwear',
    description:
      'Shop CRESCENT graphic t-shirts and exclusive street tees from Morocco. Released in small, limited streetwear batches.',
    keywords: `CRESCENT t-shirts, Moroccan streetwear tees, graphic street tees, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
  {
    slug: 'outerwear',
    name: 'Outerwear',
    aliases: ['outerwear', 'jackets', 'jacket', 'coats', 'suits', 'tracksuits'],
    title: 'Outerwear | CRESCENT Moroccan Streetwear',
    description:
      'Browse CRESCENT outerwear, jackets, and track sets designed by our Moroccan streetwear label for limited releases.',
    keywords: `CRESCENT outerwear, Moroccan streetwear jackets, limited streetwear outerwear, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
  {
    slug: 'accessories',
    name: 'Accessories',
    aliases: ['accessories', 'accessory', 'headwear', 'caps', 'bags', 'objects'],
    title: 'Accessories | CRESCENT Moroccan Streetwear',
    description:
      'Explore CRESCENT accessories, headwear, and limited-edition street objects crafted in Morocco.',
    keywords: `CRESCENT accessories, Moroccan streetwear accessories, headwear Morocco, ${OFFICIAL_SEO_KEYWORDS}`,
    defaultImage: DEFAULT_OG_IMAGE,
  },
];

export function findCollectionPreset(slugOrName: string): CollectionSeoPreset | null {
  const normalized = slugifyCollection(slugOrName);
  if (!normalized || normalized === 'all') return null;

  for (const preset of COLLECTION_SEO_CATALOG) {
    if (preset.slug === normalized || preset.aliases.includes(normalized)) {
      return preset;
    }
  }
  return null;
}

export function extractCollectionFromLocation(pathname: string, search = ''): string {
  const cleanPath = pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;
  const match = /^\/store\/collection\/([^/]+)$/i.exec(cleanPath);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  if (search) {
    try {
      const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
      const qVal = params.get('collection') || params.get('category') || '';
      if (qVal.trim()) return qVal.trim();
    } catch {
      // ignore malformed query strings
    }
  }
  return '';
}

export function extractProductSlugFromLocation(pathname: string): string {
  const cleanPath = pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname;
  const match = /^\/store\/product\/([^/]+)$/i.exec(cleanPath);
  if (match && match[1]) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
  return '';
}

function normalizeCanonicalOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin || '').trim().replace(/\/+$/, '');
  return trimmed || CANONICAL_BASE_URL;
}

function toAbsoluteUrl(origin: string, maybeRelative: string): string {
  const base = normalizeCanonicalOrigin(origin);
  if (!maybeRelative) return `${base}${DEFAULT_OG_IMAGE}`;
  if (maybeRelative.startsWith('http://') || maybeRelative.startsWith('https://')) {
    return maybeRelative;
  }
  const normalizedPath = maybeRelative.startsWith('/') ? maybeRelative : `/${maybeRelative}`;
  return `${base}${normalizedPath}`;
}

function truncateDescription(text: string, maxLen = 158): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function buildBrandSchemaGraph(opts: {
  origin?: string;
  description?: string;
  logoImageUrl?: string;
  instagramUrl?: string;
}): Array<Record<string, unknown>> {
  const baseOrigin = normalizeCanonicalOrigin(opts.origin);
  const homeUrl = `${baseOrigin}/`;
  const logoUrl = toAbsoluteUrl(baseOrigin, opts.logoImageUrl || DEFAULT_OG_IMAGE);
  const socialUrl = (opts.instagramUrl || INSTAGRAM_URL).trim() || INSTAGRAM_URL;
  const brandDescription =
    (opts.description || OFFICIAL_OG_DESCRIPTION).trim() || OFFICIAL_OG_DESCRIPTION;

  const organizationNode: Record<string, unknown> = {
    '@type': 'Organization',
    '@id': `${homeUrl}#organization`,
    name: SITE_NAME,
    url: homeUrl,
    logo: {
      '@type': 'ImageObject',
      url: logoUrl,
      width: 1200,
      height: 630,
    },
    image: logoUrl,
    description: brandDescription,
    sameAs: [socialUrl],
    address: {
      '@type': 'PostalAddress',
      addressCountry: 'MA',
    },
    areaServed: {
      '@type': 'Country',
      name: 'Morocco',
    },
  };

  const websiteNode: Record<string, unknown> = {
    '@type': 'WebSite',
    '@id': `${homeUrl}#website`,
    name: SITE_NAME,
    alternateName: OFFICIAL_OG_TITLE,
    url: homeUrl,
    description: brandDescription,
    publisher: {
      '@id': `${homeUrl}#organization`,
    },
    inLanguage: 'en',
  };

  const storeNode: Record<string, unknown> = {
    '@type': 'ClothingStore',
    '@id': `${homeUrl}#clothingstore`,
    name: SITE_NAME,
    url: homeUrl,
    image: logoUrl,
    description: brandDescription,
    brand: {
      '@id': `${homeUrl}#organization`,
    },
    parentOrganization: {
      '@id': `${homeUrl}#organization`,
    },
    sameAs: [socialUrl],
    address: {
      '@type': 'PostalAddress',
      addressCountry: 'MA',
    },
    areaServed: {
      '@type': 'Country',
      name: 'Morocco',
    },
    knowsAbout: [
      'Streetwear',
      'Clothing',
      'Moroccan streetwear',
      'Contemporary street culture',
      'Limited drops',
    ],
  };

  return [organizationNode, websiteNode, storeNode];
}

export function resolveCollectionSeo(opts: {
  collectionQuery: string;
  origin?: string;
  settings?: Partial<StoreSettings>;
  products?: Product[];
  canonicalPath?: string;
}): ResolvedSeoMetadata {
  const { collectionQuery, origin = CANONICAL_BASE_URL, settings, products = [], canonicalPath } = opts;
  const baseOrigin = normalizeCanonicalOrigin(origin);
  const slug = slugifyCollection(collectionQuery);
  const preset = findCollectionPreset(collectionQuery);
  const configuredDesc = settings?.site_description?.trim() || OFFICIAL_OG_DESCRIPTION;
  const configuredImage = settings?.og_image_url?.trim() || DEFAULT_OG_IMAGE;
  const socialUrl = settings?.instagram_url?.trim() || INSTAGRAM_URL;

  const matchingProducts =
    !slug || slug === 'all'
      ? products
      : products.filter((p) => {
          const pSlug = slugifyCollection(p.category);
          if (pSlug === slug) return true;
          if (preset && (preset.aliases.includes(pSlug) || pSlug === preset.slug)) return true;
          return p.category.trim().toLowerCase() === collectionQuery.trim().toLowerCase();
        });

  if (!slug || slug === 'all') {
    const title = 'Shop Limited Drops & Streetwear Clothing | CRESCENT';
    const description = truncateDescription(
      'Explore CRESCENT Moroccan streetwear drops. Shop exclusive hoodies, denim, jerseys, graphic tees, and outerwear crafted in limited quantities.'
    );
    const resolvedPath = canonicalPath === '/' ? '/' : canonicalPath || '/store';
    const canonicalUrl = `${baseOrigin}${resolvedPath}`;
    const ogImage = toAbsoluteUrl(baseOrigin, configuredImage);
    const brandGraph = buildBrandSchemaGraph({
      origin: baseOrigin,
      description: configuredDesc,
      logoImageUrl: configuredImage,
      instagramUrl: socialUrl,
    });

    return {
      title,
      description,
      keywords: `shop CRESCENT, ${OFFICIAL_SEO_KEYWORDS}`,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage,
      ogSiteName: SITE_NAME,
      canonicalUrl,
      robots: 'index, follow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': [
          ...brandGraph,
          {
            '@type': 'CollectionPage',
            name: title,
            description,
            url: canonicalUrl,
            image: ogImage,
            isPartOf: {
              '@id': `${baseOrigin}/#website`,
            },
            about: {
              '@id': `${baseOrigin}/#clothingstore`,
            },
            mainEntity: {
              '@type': 'ItemList',
              numberOfItems: matchingProducts.length,
              itemListElement: matchingProducts.slice(0, 24).map((p, idx) => ({
                '@type': 'ListItem',
                position: idx + 1,
                name: p.name,
                url: `${baseOrigin}/store/product/${encodeURIComponent(p.slug || p.id)}`,
              })),
            },
          },
        ],
      },
    };
  }

  const displayName =
    preset?.name ||
    matchingProducts[0]?.category ||
    collectionQuery
      .trim()
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

  const title = preset?.title || `${displayName} | CRESCENT Moroccan Streetwear`;
  const description = truncateDescription(
    preset?.description ||
      `Shop CRESCENT ${displayName} from Morocco. Exclusive streetwear clothing released in limited drops.`
  );
  const keywords =
    preset?.keywords || `CRESCENT ${displayName}, ${displayName} Morocco, ${OFFICIAL_SEO_KEYWORDS}`;
  const canonicalUrl = `${baseOrigin}/store/collection/${encodeURIComponent(preset?.slug || slug)}`;
  const ogImage = toAbsoluteUrl(baseOrigin, configuredImage);
  const brandGraph = buildBrandSchemaGraph({
    origin: baseOrigin,
    description: configuredDesc,
    logoImageUrl: configuredImage,
    instagramUrl: socialUrl,
  });

  return {
    title,
    description,
    keywords,
    ogType: 'website',
    ogTitle: title,
    ogDescription: description,
    ogImage,
    ogSiteName: SITE_NAME,
    canonicalUrl,
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        ...brandGraph,
        {
          '@type': 'CollectionPage',
          name: title,
          description,
          url: canonicalUrl,
          image: ogImage,
          isPartOf: {
            '@id': `${baseOrigin}/#website`,
          },
          about: {
            '@id': `${baseOrigin}/#clothingstore`,
          },
          mainEntity: {
            '@type': 'ItemList',
            name: `CRESCENT ${displayName}`,
            numberOfItems: matchingProducts.length,
            itemListElement: matchingProducts.slice(0, 24).map((p, idx) => ({
              '@type': 'ListItem',
              position: idx + 1,
              name: p.name,
              url: `${baseOrigin}/store/product/${encodeURIComponent(p.slug || p.id)}`,
            })),
          },
        },
      ],
    },
  };
}

export function resolveProductSeo(
  product: Product,
  origin: string = CANONICAL_BASE_URL,
  settings?: Partial<StoreSettings>
): ResolvedSeoMetadata {
  const baseOrigin = normalizeCanonicalOrigin(origin);
  const productSlug = encodeURIComponent(product.slug || product.id);
  const categoryName = (product.category || 'Streetwear').trim();
  const title = `${product.name} | CRESCENT Moroccan Streetwear`;
  const rawDesc = product.description?.trim()
    ? `${product.description.trim()} — Exclusive Moroccan streetwear drop from CRESCENT.`
    : `${product.name} from CRESCENT, a Moroccan streetwear brand focused on exclusive ${categoryName.toLowerCase()} and limited drops.`;
  const description = truncateDescription(rawDesc);
  const canonicalUrl = `${baseOrigin}/store/product/${productSlug}`;

  const fallbackOgImage = settings?.og_image_url?.trim() || DEFAULT_OG_IMAGE;
  const galleryImages = [product.front_image_url, product.back_image_url].filter(
    (img): img is string => Boolean(img && img.trim())
  );
  const primaryImage = galleryImages[0] || fallbackOgImage;
  const ogImage = toAbsoluteUrl(baseOrigin, primaryImage);
  const absoluteImages = Array.from(
    new Set(galleryImages.map((img: string) => toAbsoluteUrl(baseOrigin, img)))
  );
  if (absoluteImages.length === 0) {
    absoluteImages.push(ogImage);
  }

  const brandGraph = buildBrandSchemaGraph({
    origin: baseOrigin,
    description: settings?.site_description?.trim() || OFFICIAL_OG_DESCRIPTION,
    logoImageUrl: fallbackOgImage,
    instagramUrl: settings?.instagram_url?.trim() || INSTAGRAM_URL,
  });

  return {
    title,
    description,
    keywords: `${product.name}, ${categoryName}, ${OFFICIAL_SEO_KEYWORDS}`,
    ogType: 'product',
    ogTitle: title,
    ogDescription: description,
    ogImage,
    ogSiteName: SITE_NAME,
    canonicalUrl,
    robots: 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@graph': [
        ...brandGraph,
        {
          '@type': 'Product',
          name: product.name,
          sku: product.id,
          category: `Streetwear and clothing > ${categoryName}`,
          description,
          image: absoluteImages,
          url: canonicalUrl,
          brand: {
            '@type': 'Brand',
            name: SITE_NAME,
            url: `${baseOrigin}/`,
          },
          offers: {
            '@type': 'Offer',
            price: Number(product.price).toFixed(2),
            priceCurrency: product.currency || 'MAD',
            availability: product.sold_out
              ? 'https://schema.org/OutOfStock'
              : 'https://schema.org/InStock',
            itemCondition: 'https://schema.org/NewCondition',
            url: canonicalUrl,
            seller: {
              '@id': `${baseOrigin}/#organization`,
            },
          },
        },
      ],
    },
  };
}

export function resolveRouteSeo(opts: {
  pathname: string;
  search?: string;
  origin?: string;
  settings?: Partial<StoreSettings>;
  products?: Product[];
  selectedProduct?: Product | null;
}): ResolvedSeoMetadata {
  const {
    pathname,
    search = '',
    origin = CANONICAL_BASE_URL,
    settings,
    products = [],
    selectedProduct,
  } = opts;

  const baseOrigin = normalizeCanonicalOrigin(origin);
  const configuredTitle = settings?.site_title?.trim() || OFFICIAL_OG_TITLE;
  const configuredDesc = settings?.site_description?.trim() || OFFICIAL_OG_DESCRIPTION;
  const configuredImage = settings?.og_image_url?.trim() || DEFAULT_OG_IMAGE;
  const socialUrl = settings?.instagram_url?.trim() || INSTAGRAM_URL;

  const normalized = pathname.endsWith('/') && pathname.length > 1 ? pathname.slice(0, -1) : pathname || '/';
  const productSlugFromUrl = extractProductSlugFromLocation(normalized);

  if (productSlugFromUrl) {
    const matchedProduct =
      products.find(
        (p) =>
          p.slug === productSlugFromUrl ||
          p.id === productSlugFromUrl ||
          slugifyCollection(p.slug || p.name) === slugifyCollection(productSlugFromUrl)
      ) || selectedProduct;
    if (matchedProduct) {
      return resolveProductSeo(matchedProduct, baseOrigin, settings);
    }
  }

  if (selectedProduct) {
    return resolveProductSeo(selectedProduct, baseOrigin, settings);
  }

  const collectionQuery = extractCollectionFromLocation(normalized, search);
  const isLandingRoute = normalized === '/early-access' || normalized === '/';

  if (isLandingRoute) {
    const title = configuredTitle;
    const description = configuredDesc;
    const canonicalUrl = `${baseOrigin}/`;
    const ogImage = toAbsoluteUrl(baseOrigin, configuredImage);
    const brandGraph = buildBrandSchemaGraph({
      origin: baseOrigin,
      description,
      logoImageUrl: configuredImage,
      instagramUrl: socialUrl,
    });

    return {
      title,
      description,
      keywords: OFFICIAL_SEO_KEYWORDS,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage,
      ogSiteName: SITE_NAME,
      canonicalUrl,
      robots: 'index, follow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@graph': brandGraph,
      },
    };
  }

  if (normalized === '/account') {
    const title = 'Customer Account & Order Tracking | CRESCENT';
    const description =
      'Sign in to your CRESCENT account to track orders, view receipts, manage shipping details, and save favorite Moroccan streetwear pieces.';
    const canonicalUrl = `${baseOrigin}/account`;
    const ogImage = toAbsoluteUrl(baseOrigin, configuredImage);
    return {
      title,
      description,
      keywords: OFFICIAL_SEO_KEYWORDS,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage,
      ogSiteName: SITE_NAME,
      canonicalUrl,
      robots: 'noindex, follow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: title,
        description,
        url: canonicalUrl,
      },
    };
  }

  if (normalized === '/payment/result') {
    const title = 'Order Status & Receipt | CRESCENT';
    const description = 'View your CRESCENT order verification status and official purchase receipt.';
    const canonicalUrl = `${baseOrigin}/payment/result`;
    return {
      title,
      description,
      keywords: OFFICIAL_SEO_KEYWORDS,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage: toAbsoluteUrl(baseOrigin, configuredImage),
      ogSiteName: SITE_NAME,
      canonicalUrl,
      robots: 'noindex, nofollow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: title,
        url: canonicalUrl,
      },
    };
  }

  if (normalized === '/admin') {
    const title = 'CRESCENT Admin Portal';
    const description = 'Store administration portal for CRESCENT Moroccan streetwear.';
    const canonicalUrl = `${baseOrigin}/admin`;
    return {
      title,
      description,
      keywords: OFFICIAL_SEO_KEYWORDS,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage: toAbsoluteUrl(baseOrigin, configuredImage),
      ogSiteName: SITE_NAME,
      canonicalUrl,
      robots: 'noindex, nofollow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: title,
        url: canonicalUrl,
      },
    };
  }

  if (normalized === '/owner' || normalized.startsWith('/owner/')) {
    const title = 'CRESCENT OWNER';
    const description = 'CRESCENT Owner order management and catalog portal.';
    const canonicalUrl = `${baseOrigin}/owner`;
    return {
      title,
      description,
      keywords: OFFICIAL_SEO_KEYWORDS,
      ogType: 'website',
      ogTitle: title,
      ogDescription: description,
      ogImage: toAbsoluteUrl(baseOrigin, '/owner-icon-512.png'),
      ogSiteName: 'CRESCENT OWNER',
      canonicalUrl,
      robots: 'noindex, nofollow',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: title,
        url: canonicalUrl,
      },
    };
  }

  if (
    normalized === '/store' ||
    normalized.startsWith('/store/collection') ||
    normalized.startsWith('/store/product')
  ) {
    const canonicalPath = normalized.startsWith('/store/collection') ? normalized : '/store';
    return resolveCollectionSeo({
      collectionQuery,
      origin: baseOrigin,
      settings,
      products,
      canonicalPath,
    });
  }

  return resolveCollectionSeo({
    collectionQuery,
    origin: baseOrigin,
    settings,
    products,
    canonicalPath: '/store',
  });
}
