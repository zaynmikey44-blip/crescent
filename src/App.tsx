import React, { Suspense, lazy, useEffect, useState } from 'react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { CrescentProvider, useCrescent } from './context/CrescentContext';

const EarlyAccessPage = lazy(() =>
  import('./pages/EarlyAccessPage').then((m) => ({ default: m.EarlyAccessPage }))
);
const StorefrontPage = lazy(() =>
  import('./pages/StorefrontPage').then((m) => ({ default: m.StorefrontPage }))
);
const CustomerAccountPage = lazy(() =>
  import('./pages/CustomerAccountPage').then((m) => ({ default: m.CustomerAccountPage }))
);
const PaymentResultPage = lazy(() =>
  import('./pages/PaymentResultPage').then((m) => ({ default: m.PaymentResultPage }))
);
const AdminDashboardPage = lazy(() =>
  import('./pages/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage }))
);
const AdminLoginPage = lazy(() =>
  import('./pages/AdminLoginPage').then((m) => ({ default: m.AdminLoginPage }))
);
const OwnerAppPage = lazy(() =>
  import('./pages/OwnerAppPage').then((m) => ({ default: m.OwnerAppPage }))
);
const CartDrawer = lazy(() =>
  import('./components/CartDrawer').then((m) => ({ default: m.CartDrawer }))
);
const ProductDetailOverlay = lazy(() =>
  import('./components/ProductDetailOverlay').then((m) => ({ default: m.ProductDetailOverlay }))
);

const isStorePath = (path: string) =>
  path === '/store' || path.startsWith('/store/collection/') || path.startsWith('/store/product/');

const PageFallback: React.FC = () => (
  <div className="min-h-screen bg-black text-white" aria-hidden="true" />
);

const RouterView: React.FC = () => {
  const {
    route,
    routeSearch,
    ownerToken,
    selectedProduct,
    isCartOpen,
    configLoaded,
    isVisitorLocked,
  } = useCrescent();
  const [productModalMounted, setProductModalMounted] = useState(false);
  const [cartMounted, setCartMounted] = useState(false);

  useEffect(() => {
    if (selectedProduct && !isVisitorLocked) setProductModalMounted(true);
  }, [selectedProduct, isVisitorLocked]);

  useEffect(() => {
    if (isCartOpen && !isVisitorLocked) setCartMounted(true);
  }, [isCartOpen, isVisitorLocked]);

  const renderPage = () => {
    if (route === '/owner' || route.startsWith('/owner/')) {
      return <OwnerAppPage />;
    }
    if (route === '/admin') {
      return ownerToken ? <AdminDashboardPage /> : <AdminLoginPage />;
    }
    if (!configLoaded) {
      return <PageFallback />;
    }
    if (isVisitorLocked) {
      if (route === '/payment/result' && new URLSearchParams(routeSearch).get('orderId')) {
        return <PaymentResultPage />;
      }
      return <EarlyAccessPage />;
    }
    if (isStorePath(route)) {
      return <StorefrontPage />;
    }
    switch (route) {
      case '/':
      case '/early-access':
        return <EarlyAccessPage />;
      case '/account':
        return <CustomerAccountPage />;
      case '/payment/result':
        return <PaymentResultPage />;
      default:
        return <EarlyAccessPage />;
    }
  };

  return (
    <>
      <Suspense fallback={<PageFallback />}>{renderPage()}</Suspense>

      {!isVisitorLocked && productModalMounted && (
        <Suspense fallback={null}>
          <ProductDetailOverlay />
        </Suspense>
      )}
      {!isVisitorLocked && cartMounted && (
        <Suspense fallback={null}>
          <CartDrawer />
        </Suspense>
      )}
    </>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <CrescentProvider>
        <RouterView />
      </CrescentProvider>
    </ErrorBoundary>
  );
}
