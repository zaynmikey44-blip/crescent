import React, { useEffect, useState } from 'react';
import { Menu, Search, ShoppingBag, X } from 'lucide-react';
import { useCrescent } from '../context/CrescentContext';
import { CrescentLogo3D } from './CrescentLogo3D';
import { InstagramIcon } from './InstagramIcon';

export const StoreHeader: React.FC = () => {
  const {
    route,
    navigate,
    cartCount,
    setIsCartOpen,
    customerUser,
    ownerToken,
    isVisitorLocked,
    setPendingSearchFocus,
  } = useCrescent();
  const [mobileOpen, setMobileOpen] = useState(false);
  const storePath = '/store';

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const handleNav = (to: string) => {
    setMobileOpen(false);
    navigate(to);
  };

  const handleSearchClick = () => {
    if (isVisitorLocked) return;
    setMobileOpen(false);
    const isOnStore =
      route === '/store' || route.startsWith('/store/collection/');
    if (!isOnStore) {
      setPendingSearchFocus(true);
      navigate(storePath);
    } else {
      window.dispatchEvent(new CustomEvent('crescent:toggle-search'));
    }
  };

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-[#B85C62]/30 bg-black/88 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-3 sm:gap-8 px-3 sm:px-8">
          {/* Mobile Left Hamburger / Desktop Left Brand Wordmark */}
          <div className="flex items-center gap-3 shrink-0">
            {!isVisitorLocked && (
              <button
                type="button"
                onClick={() => setMobileOpen((v) => !v)}
                aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
                className="flex h-10 w-10 items-center justify-center text-white hover:text-[#D99A9D] md:hidden"
              >
                {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </button>
            )}

            <button
              type="button"
              onClick={() => handleNav('/')}
              aria-label="CRESCENT Homepage"
              className="hidden md:flex items-center shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
            >
              <CrescentLogo3D size="sm" interactive={false} />
            </button>
          </div>

          {/* Mobile Centered Brand Wordmark linking to Homepage */}
          <button
            type="button"
            onClick={() => handleNav('/')}
            aria-label="CRESCENT Homepage"
            className="flex items-center justify-center md:hidden focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white"
          >
            <CrescentLogo3D size="sm" interactive={false} />
          </button>

          {/* Desktop Center Navigation Links */}
          {!isVisitorLocked && (
            <nav className="hidden md:flex items-center gap-7 text-xs font-medium tracking-[0.16em] uppercase text-white">
              <button
                type="button"
                onClick={() => handleNav('/')}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-[#CE777C] ${
                  route === '/' || route === '/early-access'
                    ? 'text-[#D99A9D] border-b-2 border-[#B85C62]'
                    : 'text-white'
                }`}
              >
                Home
              </button>
              <button
                type="button"
                onClick={() => handleNav(storePath)}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-[#CE777C] ${
                  route === '/store' || route.startsWith('/store/collection/')
                    ? 'text-[#D99A9D] border-b-2 border-[#B85C62]'
                    : 'text-white'
                }`}
              >
                Collection
              </button>
              <button
                type="button"
                onClick={() => handleNav('/account')}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-[#CE777C] ${
                  route === '/account'
                    ? 'text-[#D99A9D] border-b-2 border-[#B85C62]'
                    : 'text-white'
                }`}
              >
                {customerUser ? 'Account' : 'Sign In'}
              </button>
              {ownerToken && (
                <button
                  type="button"
                  onClick={() => handleNav('/admin')}
                  className={`whitespace-nowrap shrink-0 py-1 transition-colors hover:text-[#CE777C] ${
                    route === '/admin'
                      ? 'text-[#D99A9D] border-b-2 border-[#B85C62]'
                      : 'text-white'
                  }`}
                >
                  Dashboard
                </button>
              )}
              <InstagramIcon />
            </nav>
          )}

          {/* Right Actions: Search + Bag */}
          {!isVisitorLocked ? (
            <div className="flex items-center gap-1 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={handleSearchClick}
                aria-label="Search products"
                className="flex h-10 w-10 items-center justify-center text-white transition-colors hover:text-[#D99A9D]"
              >
                <Search className="h-[18px] w-[18px]" />
              </button>

              <button
                type="button"
                onClick={() => setIsCartOpen(true)}
                aria-label={`Open shopping bag (${cartCount} items)`}
                className="relative inline-flex h-10 items-center gap-2 px-2 sm:px-3 text-xs tracking-[0.12em] uppercase text-white transition-colors hover:text-[#D99A9D] whitespace-nowrap shrink-0"
              >
                <ShoppingBag className="h-[18px] w-[18px]" />
                {cartCount > 0 && (
                  <span className="bg-[#D99A9D] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#0B0607] tabular-nums">
                    {cartCount}
                  </span>
                )}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <InstagramIcon />
            </div>
          )}
        </div>
      </header>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <>
          <div
            onClick={() => setMobileOpen(false)}
            className="fixed inset-x-0 bottom-0 top-16 z-20 bg-black/60 md:hidden"
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-label="Mobile Navigation"
            className="fixed inset-x-0 top-16 z-30 border-b border-[#B85C62]/35 bg-[#060608]/95 px-6 py-6 backdrop-blur-xl md:hidden"
          >
            <div className="flex flex-col gap-3 text-sm tracking-[0.14em] uppercase">
              <button
                type="button"
                onClick={() => handleNav('/')}
                className="flex min-h-[44px] items-center justify-between border-b border-white/10 text-left text-white hover:text-[#D99A9D]"
              >
                <span>Home</span>
                <span className="font-mono text-xs text-[#CE777C]">01</span>
              </button>
              <button
                type="button"
                onClick={() => handleNav(storePath)}
                className="flex min-h-[44px] items-center justify-between border-b border-white/10 text-left text-[#D99A9D] font-semibold"
              >
                <span>Collection</span>
                <span className="font-mono text-xs text-[#CE777C]">02</span>
              </button>
              <button
                type="button"
                onClick={() => handleNav('/account')}
                className="flex min-h-[44px] items-center justify-between border-b border-white/10 text-left text-white hover:text-[#D99A9D]"
              >
                <span>{customerUser ? 'Account' : 'Customer Sign In'}</span>
                <span className="font-mono text-xs text-[#CE777C]">03</span>
              </button>
              {ownerToken && (
                <button
                  type="button"
                  onClick={() => handleNav('/admin')}
                  className="flex min-h-[44px] items-center justify-between border-b border-white/10 text-left text-white hover:text-[#D99A9D]"
                >
                  <span>Admin Dashboard</span>
                  <span className="font-mono text-xs text-[#CE777C]">04</span>
                </button>
              )}
              <div className="pt-2">
                <InstagramIcon showLabel />
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
};
