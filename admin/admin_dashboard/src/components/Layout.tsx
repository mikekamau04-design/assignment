import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { BrandMark } from './BrandMark';
import { LiveToasts, NotificationBell } from './NotificationBell';
import { ThemeSwitch } from './ThemeSwitch';

/** Sidebar entries. Each appears only when the signed-in admin holds its permission. */
export const NAV: { to: string; text: string; icon: string; permission?: string; group?: string }[] = [
  { to: '/', text: 'Dashboard', icon: '◧', permission: 'dashboard.view' },
  { to: '/users', text: 'Users', icon: '☺', permission: 'users.view' },
  { to: '/vendors', text: 'Vendors', icon: '⌂', permission: 'vendors.view' },
  { to: '/riders', text: 'Riders', icon: '➤', permission: 'riders.view' },
  { to: '/products', text: 'Products', icon: '▦', permission: 'products.view' },
  { to: '/categories', text: 'Categories', icon: '☰', permission: 'categories.manage' },
  { to: '/orders', text: 'Orders', icon: '✉', permission: 'orders.view' },
  { to: '/deliveries', text: 'Deliveries', icon: '⇄', permission: 'orders.view' },
  { to: '/map', text: 'Live map', icon: '⌖', permission: 'vendors.view' },
  { to: '/finance', text: 'Payments & finance', icon: '₭', permission: 'transactions.view' },
  { to: '/support', text: 'Support', icon: '✆', permission: 'support.manage' },
  { to: '/advertisements', text: 'Advertisements', icon: '✦', permission: 'ads.manage' },
  { to: '/promotions', text: 'Promotions', icon: '%', permission: 'promotions.manage' },
  { to: '/ratings', text: 'Ratings & reviews', icon: '★', permission: 'reviews.moderate' },
  { to: '/reports', text: 'Reports', icon: '⇩', permission: 'reports.export' },
  { to: '/audit', text: 'Audit log', icon: '⚑', permission: 'audit.view' },
  { to: '/settings', text: 'Settings', icon: '⚙', permission: 'settings.view' },
  { to: '/status', text: 'System status', icon: '♥' },
  // Super Admin section. Security Center is listed here; who can open it is unchanged
  // (anyone holding security.view, which the Admin role has by default).
  { to: '/security', text: 'Security Center', icon: '⛨', permission: 'security.view', group: 'Super Admin' },
  { to: '/intelligence', text: 'Data & Intelligence', icon: '◔', permission: 'analytics.view', group: 'Super Admin' },
  { to: '/admins', text: 'Admin management', icon: '♛', permission: 'admins.manage', group: 'Super Admin' },
  { to: '/roles', text: 'Roles & permissions', icon: '⚿', permission: 'roles.manage', group: 'Super Admin' },
  { to: '/financial-management', text: 'Financial management', icon: '%', permission: 'finance.view', group: 'Super Admin' },
  { to: '/rankings', text: 'Top performers', icon: '♕', permission: 'analytics.view', group: 'Super Admin' },
  { to: '/locations', text: 'Kenya locations', icon: '⌖', permission: 'locations.manage', group: 'Super Admin' },
  { to: '/themes', text: 'Shop themes', icon: '◐', permission: 'themes.manage', group: 'Super Admin' },
  { to: '/system-audit', text: 'System audit', icon: '⚖', permission: 'admins.manage', group: 'Super Admin' },
];

export function Layout() {
  const { user, can, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const items = NAV.filter((n) => !n.permission || can(n.permission));
  // The Super Admin area looks different (gold-led stripe, a marker in the top bar),
  // so an admin always knows when they are in the high-privilege part.
  const { pathname } = useLocation();
  const inSuperArea = NAV.some((n) => n.group === 'Super Admin' && (pathname === n.to || pathname.startsWith(`${n.to}/`)));

  return (
    <div className={`app ${inSuperArea ? 'app--super' : ''}`}>
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <aside className={`sidebar ${open ? 'sidebar--open' : ''}`}>
        <div className="brand">
          <BrandMark />
          <span className="brand__name">AfriCart</span>
          <span className="brand__tag">Admin</span>
        </div>
        <nav aria-label="Main">
          {items.map((n, i) => (
            <div key={n.to}>
              {n.group && n.group !== items[i - 1]?.group && (
                <div className={`nav-group ${n.group === 'Super Admin' ? 'nav-group--super' : ''}`}>
                  {n.group === 'Super Admin' && <span aria-hidden="true">♛</span>}
                  {n.group}
                </div>
              )}
              <NavLink to={n.to} end={n.to === '/'} className="nav-link" onClick={() => setOpen(false)}>
                <span className="nav-link__icon" aria-hidden="true">
                  {n.icon}
                </span>
                {n.text}
              </NavLink>
            </div>
          ))}
        </nav>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setOpen((o) => !o)} aria-label="Menu" aria-expanded={open}>
            ☰
          </button>
          {inSuperArea && <span className="area-chip">♛ Super Admin area</span>}
          <div className="topbar__spacer" />
          <ThemeSwitch />
          <NotificationBell />
          <div className="user-chip">
            <span className="user-chip__name">{user?.fullName}</span>
            <span className="muted">{user?.roles.includes('SUPER_ADMIN') ? 'Super Admin' : 'Admin'}</span>
          </div>
          <button className="btn btn--ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        </header>
        <main id="main" className="content">
          <Outlet />
        </main>
        <LiveToasts />
      </div>
    </div>
  );
}
