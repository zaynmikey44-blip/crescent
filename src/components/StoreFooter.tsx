import React, { Suspense, lazy, useState } from 'react';
import { useCrescent } from '../context/CrescentContext';
import { COLLECTION_SEO_CATALOG } from '../lib/seo';
import { CrescentLogo3D } from './CrescentLogo3D';
import { InstagramIcon } from './InstagramIcon';
import type { LegalDocType } from './LegalModals';

const LegalModal = lazy(() =>
  import('./LegalModals').then((m) => ({ default: m.LegalModal }))
);

export const StoreFooter: React.FC = () => {
  const { navigate, settings, hiddenCategories } = useCrescent();
  const [legalDoc, setLegalDoc] = useState<LegalDocType>(null);

  const hiddenCategorySet = new Set(hiddenCategories.map((c) => c.trim().toLowerCase()));
  const visibleCollections = COLLECTION_SEO_CATALOG.filter(
    (col) => !hiddenCategorySet.has(col.slug.toLowerCase())
  ).slice(0, 5);

  return (
    <>
      <footer className="relative z-10 border-t border-[#B85C62]/30 bg-black/88 px-4 py-14 backdrop-blur-md sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-col gap-10 md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => navigate('/')}
              aria-label="CRESCENT Homepage"
              className="inline-flex items-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#B85C62]"
            >
              <CrescentLogo3D size="sm" interactive={false} />
            </button>
            <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#D99A9D]">
              {settings.brand_tagline}
            </p>
            <p className="max-w-sm text-xs leading-relaxed text-[#BDBDBD]">
              {settings.footer_about_text ||
                'Independent Casablanca streetwear house. Reconstructed distressed denim, woodland camo underlays, weathered Moroccan archive jerseys, and calligraphic chrome graphics built in limited batches.'}
            </p>
            <div className="pt-1">
              <InstagramIcon showLabel />
            </div>
          </div>

          <div className="flex flex-col items-start gap-4 md:items-end">
            {visibleCollections.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[11px] tracking-[0.14em] uppercase text-[#BDBDBD]">
                {visibleCollections.map((col) => (
                  <a
                    key={col.slug}
                    href={`/store/collection/${encodeURIComponent(col.slug)}`}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(`/store/collection/${encodeURIComponent(col.slug)}`);
                    }}
                    className="hover:text-[#D99A9D] transition-colors"
                  >
                    {col.name}
                  </a>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-xs font-medium tracking-[0.14em] uppercase text-white">
              <button type="button" onClick={() => navigate('/')} className="hover:text-[#CE777C] transition-colors">
                Home
              </button>
              <button
                type="button"
                onClick={() => navigate('/store')}
                className="hover:text-[#CE777C] transition-colors"
              >
                Storefront
              </button>
              <button type="button" onClick={() => navigate('/account')} className="hover:text-[#CE777C] transition-colors">
                Account
              </button>
              <button type="button" onClick={() => setLegalDoc('terms')} className="hover:text-[#CE777C] transition-colors">
                Terms of Service
              </button>
              <button type="button" onClick={() => setLegalDoc('privacy')} className="hover:text-[#CE777C] transition-colors">
                Privacy Policy
              </button>
            </div>
          </div>
        </div>

        <div className="mx-auto mt-10 flex max-w-7xl flex-col gap-2 border-t border-white/10 pt-6 text-xs text-[#BDBDBD]/80 sm:flex-row sm:items-center sm:justify-between">
          <span>© {new Date().getFullYear()} CRESCENT. All rights reserved.</span>
          <span className="text-[#BDBDBD]">
            {settings.free_shipping_enabled
              ? `${settings.free_shipping_label || 'Free Shipping'} · `
              : ''}
            {settings.whatsapp_ordering_enabled
              ? 'NardoPay & WhatsApp Ordering · Casablanca, Morocco'
              : 'NardoPay Card Checkout · Casablanca, Morocco'}
          </span>
        </div>
      </footer>

      {legalDoc && (
        <Suspense fallback={null}>
          <LegalModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
        </Suspense>
      )}
    </>
  );
};
