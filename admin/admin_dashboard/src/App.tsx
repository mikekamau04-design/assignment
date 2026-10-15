import { lazy, Suspense, type ReactNode } from 'react';
import { ReauthHost } from './components/ReauthHost';
import { Navigate, Route, Routes } from 'react-router';
import { useAuth } from './auth/AuthContext';
import { Layout, NAV } from './components/Layout';
import { Loading, PageHeader } from './components/ui';
import { LoginPage } from './pages/LoginPage';

// Each page is its own download, so the charts library only loads where charts are shown.
const AdvertisementDetailPage = lazy(() => import('./pages/AdvertisementsPage').then((m) => ({ default: m.AdvertisementDetailPage })));
const AdvertisementFormPage = lazy(() => import('./pages/AdvertisementsPage').then((m) => ({ default: m.AdvertisementFormPage })));
const AdvertisementsPage = lazy(() => import('./pages/AdvertisementsPage').then((m) => ({ default: m.AdvertisementsPage })));
const PromotionsPage = lazy(() => import('./pages/PromotionsPage').then((m) => ({ default: m.PromotionsPage })));
const SupportPage = lazy(() => import('./pages/SupportPage').then((m) => ({ default: m.SupportPage })));
const FinancialManagementPage = lazy(() => import('./pages/superadmin/finance/FinancialManagementPage').then((m) => ({ default: m.FinancialManagementPage })));
const RankingsPage = lazy(() => import('./pages/superadmin/RankingsPage').then((m) => ({ default: m.RankingsPage })));
const LiveMapPage = lazy(() => import('./pages/LiveMapPage').then((m) => ({ default: m.LiveMapPage })));
const AuditPage = lazy(() => import('./pages/AuditPage').then((m) => ({ default: m.AuditPage })));
const CategoriesPage = lazy(() => import('./pages/CategoriesPage').then((m) => ({ default: m.CategoriesPage })));
const DashboardPage = lazy(() => import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const DeliveriesPage = lazy(() => import('./pages/DeliveriesPage').then((m) => ({ default: m.DeliveriesPage })));
const DeliveryDetailPage = lazy(() => import('./pages/DeliveriesPage').then((m) => ({ default: m.DeliveryDetailPage })));
const FinancePage = lazy(() => import('./pages/FinancePage').then((m) => ({ default: m.FinancePage })));
const OrderDetailPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrderDetailPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const ProductsPage = lazy(() => import('./pages/ProductsPage').then((m) => ({ default: m.ProductsPage })));
const RatingsPage = lazy(() => import('./pages/RatingsPage').then((m) => ({ default: m.RatingsPage })));
const ReportsPage = lazy(() => import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const RiderDetailPage = lazy(() => import('./pages/RidersPage').then((m) => ({ default: m.RiderDetailPage })));
const RidersPage = lazy(() => import('./pages/RidersPage').then((m) => ({ default: m.RidersPage })));
const SecurityPage = lazy(() => import('./pages/SecurityPage').then((m) => ({ default: m.SecurityPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const StatusPage = lazy(() => import('./pages/StatusPage').then((m) => ({ default: m.StatusPage })));
const UserDetailPage = lazy(() => import('./pages/UsersPage').then((m) => ({ default: m.UserDetailPage })));
const UsersPage = lazy(() => import('./pages/UsersPage').then((m) => ({ default: m.UsersPage })));
const RelocationsPage = lazy(() => import('./pages/VendorsPage').then((m) => ({ default: m.RelocationsPage })));
const VendorDetailPage = lazy(() => import('./pages/VendorsPage').then((m) => ({ default: m.VendorDetailPage })));
const VendorsPage = lazy(() => import('./pages/VendorsPage').then((m) => ({ default: m.VendorsPage })));
const IntelligencePage = lazy(() => import('./pages/superadmin/IntelligencePage').then((m) => ({ default: m.IntelligencePage })));
const AdminsPage = lazy(() => import('./pages/superadmin/AdminsPage').then((m) => ({ default: m.AdminsPage })));
const RolesPage = lazy(() => import('./pages/superadmin/RolesPage').then((m) => ({ default: m.RolesPage })));
const LocationsPage = lazy(() => import('./pages/superadmin/LocationsPage').then((m) => ({ default: m.LocationsPage })));
const ThemesPage = lazy(() => import('./pages/superadmin/ThemesPage').then((m) => ({ default: m.ThemesPage })));
const SystemAuditPage = lazy(() => import('./pages/superadmin/SystemAuditPage').then((m) => ({ default: m.SystemAuditPage })));

/**
 * Hides a page the admin has no permission for. The API enforces the same
 * permissions on every request; this only avoids showing pages that would fail.
 */
function Guard({ permission, children }: { permission: string; children: ReactNode }) {
  const { can } = useAuth();
  if (can(permission)) return <>{children}</>;
  return (
    <>
      <PageHeader title="Not available" />
      <div className="alert alert--info">Your role does not include this section ({permission}). Ask a Super Admin if you need it.</div>
    </>
  );
}

/** The first page this admin may open (not everyone has the dashboard). */
function Home() {
  const { can } = useAuth();
  if (can('dashboard.view')) return <DashboardPage />;
  const first = NAV.find((n) => n.permission && can(n.permission));
  return <Navigate to={first ? first.to : '/status'} replace />;
}

export default function App() {
  const { status } = useAuth();
  if (status === 'loading') return <Loading text="Opening AfriCart Admin…" />;
  if (status === 'signed-out') return <LoginPage />;

  const g = (permission: string, page: ReactNode) => <Guard permission={permission}>{page}</Guard>;
  return (
    <Suspense fallback={<Loading />}>
      <ReauthHost />
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="users" element={g('users.view', <UsersPage />)} />
          <Route path="users/:id" element={g('users.view', <UserDetailPage />)} />
          <Route path="vendors" element={g('vendors.view', <VendorsPage />)} />
          <Route path="vendors/relocations" element={g('vendors.edit', <RelocationsPage />)} />
          <Route path="vendors/:id" element={g('vendors.approve', <VendorDetailPage />)} />
          <Route path="riders" element={g('riders.view', <RidersPage />)} />
          <Route path="map" element={g('vendors.view', <LiveMapPage />)} />
          <Route path="riders/:id" element={g('riders.approve', <RiderDetailPage />)} />
          <Route path="products" element={g('products.view', <ProductsPage />)} />
          <Route path="categories" element={g('categories.manage', <CategoriesPage />)} />
          <Route path="orders" element={g('orders.view', <OrdersPage />)} />
          <Route path="orders/:id" element={g('orders.view', <OrderDetailPage />)} />
          <Route path="deliveries" element={g('orders.view', <DeliveriesPage />)} />
          <Route path="deliveries/:id" element={g('orders.view', <DeliveryDetailPage />)} />
          <Route path="finance" element={g('transactions.view', <FinancePage />)} />
          <Route path="support" element={g('support.manage', <SupportPage />)} />
          <Route path="support/:id" element={g('support.manage', <SupportPage />)} />
          <Route path="advertisements" element={g('ads.manage', <AdvertisementsPage />)} />
          <Route path="promotions" element={g('promotions.manage', <PromotionsPage />)} />
          <Route path="advertisements/new" element={g('ads.manage', <AdvertisementFormPage />)} />
          <Route path="advertisements/:id" element={g('ads.manage', <AdvertisementDetailPage />)} />
          <Route path="advertisements/:id/edit" element={g('ads.manage', <AdvertisementFormPage />)} />
          <Route path="ratings" element={g('reviews.moderate', <RatingsPage />)} />
          <Route path="reports" element={g('reports.export', <ReportsPage />)} />
          <Route path="audit" element={g('audit.view', <AuditPage />)} />
          <Route path="security" element={g('security.view', <SecurityPage />)} />
          <Route path="settings" element={g('settings.view', <SettingsPage />)} />
          <Route path="status" element={<StatusPage />} />
          <Route path="intelligence" element={g('analytics.view', <IntelligencePage />)} />
          <Route path="admins" element={g('admins.manage', <AdminsPage />)} />
          <Route path="roles" element={g('roles.manage', <RolesPage />)} />
          <Route path="commissions" element={<Navigate to="/financial-management?tab=pricing" replace />} />
          <Route path="financial-management" element={g('finance.view', <FinancialManagementPage />)} />
          <Route path="rankings" element={g('analytics.view', <RankingsPage />)} />
          <Route path="locations" element={g('locations.manage', <LocationsPage />)} />
          <Route path="themes" element={g('themes.manage', <ThemesPage />)} />
          <Route path="system-audit" element={g('audit.view', <SystemAuditPage />)} />
          <Route
            path="*"
            element={
              <>
                <PageHeader title="Page not found" />
                <p>
                  <a href="/">Go to the start page</a>
                </p>
              </>
            }
          />
        </Route>
      </Routes>
    </Suspense>
  );
}
