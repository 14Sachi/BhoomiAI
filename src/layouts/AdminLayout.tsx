import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Bell,
  CheckSquare,
  Database,
  FileClock,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { LanguageSwitcher } from '../components/LanguageSwitcher.tsx';
import { BhoomiLogo } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useI18n } from '../context/I18nContext.tsx';
import type { TranslationKey } from '../i18n/en.ts';
import { bhoomiApi } from '../services/api.ts';

interface NavItem {
  to: string;
  labelKey: TranslationKey;
  icon: React.ReactNode;
  roles?: Array<'administrator' | 'officer' | 'reviewer'>;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', labelKey: 'nav.dashboard', icon: <LayoutDashboard className="w-4 h-4" aria-hidden="true" /> },
  {
    to: '/upload',
    labelKey: 'nav.upload',
    icon: <Upload className="w-4 h-4" aria-hidden="true" />,
    roles: ['administrator', 'officer'],
  },
  { to: '/verification', labelKey: 'nav.verification', icon: <CheckSquare className="w-4 h-4" aria-hidden="true" /> },
  { to: '/records', labelKey: 'nav.records', icon: <Database className="w-4 h-4" aria-hidden="true" /> },
  { to: '/history', labelKey: 'nav.history', icon: <FileClock className="w-4 h-4" aria-hidden="true" /> },
  { to: '/audit', labelKey: 'nav.audit', icon: <ShieldCheck className="w-4 h-4" aria-hidden="true" /> },
  { to: '/settings', labelKey: 'nav.settings', icon: <Settings className="w-4 h-4" aria-hidden="true" /> },
];

export function AdminLayout() {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [backendHealth, setBackendHealth] = useState<'connected' | 'degraded' | 'checking'>('checking');
  const [alerts, setAlerts] = useState<{ pending: number; duplicates: number; issues: number }>({
    pending: 0,
    duplicates: 0,
    issues: 0,
  });

  const menuToggleRef = useRef<HTMLButtonElement | null>(null);
  const closeMenuBtnRef = useRef<HTMLButtonElement | null>(null);
  const notifToggleRef = useRef<HTMLButtonElement | null>(null);

  const getRouteMeta = (pathname: string): { title: string; crumbs: string[] } => {
    const brand = t('common.brandName');
    if (pathname === '/') return { title: t('nav.dashboard'), crumbs: [brand, t('nav.dashboard')] };
    if (pathname === '/upload') return { title: t('nav.upload'), crumbs: [brand, t('nav.upload')] };
    if (pathname === '/verification') return { title: t('nav.verification'), crumbs: [brand, t('nav.verification')] };
    if (pathname.startsWith('/verification/')) {
      const id = pathname.split('/')[2];
      return {
        title: `${t('nav.verificationWorkspace')} #${id}`,
        crumbs: [brand, t('nav.verification'), `#${id}`],
      };
    }
    if (pathname === '/records') return { title: t('nav.records'), crumbs: [brand, t('nav.records')] };
    if (pathname.startsWith('/records/')) {
      const id = pathname.split('/')[2];
      return {
        title: `${t('nav.recordDetail')} #${id}`,
        crumbs: [brand, t('nav.records'), `#${id}`],
      };
    }
    if (pathname === '/history') return { title: t('nav.history'), crumbs: [brand, t('nav.history')] };
    if (pathname === '/audit') return { title: t('nav.audit'), crumbs: [brand, t('nav.audit')] };
    if (pathname === '/settings') return { title: t('nav.settings'), crumbs: [brand, t('nav.settings')] };
    return { title: brand, crumbs: [brand] };
  };

  const meta = getRouteMeta(location.pathname);

  useEffect(() => {
    setMobileMenuOpen(false);
    setNotifOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    closeMenuBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMobileMenuOpen(false);
        menuToggleRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (!notifOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setNotifOpen(false);
        notifToggleRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [notifOpen]);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      try {
        const health = await bhoomiApi.getHealth();
        if (active) setBackendHealth(health.status);
      } catch {
        if (active) setBackendHealth('degraded');
      }
      try {
        const dash = await bhoomiApi.getDashboard();
        if (active) {
          setAlerts({
            pending: dash.totals.pendingVerification,
            duplicates: dash.totals.duplicateRiskRecords,
            issues: dash.totals.recordsWithValidationIssues,
          });
        }
      } catch {
        // silent if unauthorized
      }
    };
    checkStatus();
    const timer = window.setInterval(checkStatus, 45000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [location.pathname]);

  const visibleNav = NAV_ITEMS.filter(
    (item) => !item.roles || (user && item.roles.includes(user.role)),
  );

  const handleSignOut = async () => {
    await logout();
    navigate('/');
  };

  const roleLabel = user ? t(`role.${user.role}` as TranslationKey) : '';

  return (
    <div className="min-h-screen flex bg-[#F6F8F7] text-[#0F1D2B]">
      {/* Keyboard Skip Link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:px-4 focus:py-2 focus:rounded-md focus:bg-[#14533C] focus:text-white focus:text-sm focus:font-semibold"
      >
        {t('common.skipToContent')}
      </a>

      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white border-r border-[#DCE3E0]">
        <div className="h-16 px-5 flex items-center border-b border-[#E5EAE8]">
          <Link to="/" className="rounded" aria-label={t('common.brandName')}>
            <BhoomiLogo />
          </Link>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Primary Navigation">
          {visibleNav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex items-center justify-between px-3 py-2.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#EBF3EF] text-[#14533C]'
                    : 'text-[#3B4C5C] hover:bg-[#F3F6F5] hover:text-[#0F1D2B]'
                }`
              }
            >
              <span className="flex items-center gap-3">
                {item.icon}
                <span>{t(item.labelKey)}</span>
              </span>
              {item.to === '/verification' && alerts.pending > 0 && (
                <span className="font-mono tabular-nums text-xs font-semibold text-[#9A3412]">
                  {alerts.pending}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="px-4 py-4 border-t border-[#E5EAE8] text-xs text-[#4B5B6B] leading-relaxed">
          <p className="font-medium text-[#2C3E50]">{t('common.brandSubtitle')}</p>
          <p className="mt-1">{t('common.humanInLoopNote')}</p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label={t('common.openNav')}
        >
          <div
            className="fixed inset-0 bg-[#0F1D2B]/40"
            onClick={() => {
              setMobileMenuOpen(false);
              menuToggleRef.current?.focus();
            }}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[82vw] bg-white h-full flex flex-col border-r border-[#DCE3E0]">
            <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5EAE8]">
              <BhoomiLogo />
              <button
                ref={closeMenuBtnRef}
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  menuToggleRef.current?.focus();
                }}
                aria-label={t('common.closeNav')}
                className="p-2 text-[#4B5B6B] hover:text-[#0F1D2B] rounded-md"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Mobile Navigation">
              {visibleNav.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) =>
                    `flex items-center justify-between px-3 py-2.5 rounded-md text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-[#EBF3EF] text-[#14533C]'
                        : 'text-[#3B4C5C] hover:bg-[#F3F6F5] hover:text-[#0F1D2B]'
                    }`
                  }
                >
                  <span className="flex items-center gap-3">
                    {item.icon}
                    <span>{t(item.labelKey)}</span>
                  </span>
                  {item.to === '/verification' && alerts.pending > 0 && (
                    <span className="font-mono tabular-nums text-xs font-semibold text-[#9A3412]">
                      {alerts.pending}
                    </span>
                  )}
                </NavLink>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 bg-white border-b border-[#DCE3E0] px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          {/* Left Zone: Mobile toggle + Breadcrumbs & Page Title */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              ref={menuToggleRef}
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t('common.openNav')}
              aria-expanded={mobileMenuOpen}
              className="lg:hidden p-2 -ml-2 text-[#3B4C5C] hover:text-[#0F1D2B] rounded-md"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs text-[#4B5B6B]">
                {meta.crumbs.map((crumb, idx) => (
                  <React.Fragment key={`${crumb}-${idx}`}>
                    {idx > 0 && <span aria-hidden="true">/</span>}
                    <span className={idx === meta.crumbs.length - 1 ? 'text-[#2C3E50] font-medium' : ''}>
                      {crumb}
                    </span>
                  </React.Fragment>
                ))}
              </nav>
              <h1 className="text-base sm:text-lg font-semibold text-[#0F1D2B] truncate leading-tight">
                {meta.title}
              </h1>
            </div>
          </div>

          {/* Right Zone: Language Switcher + Backend Status + Notifications + Logged-in User */}
          <div className="flex items-center gap-3 sm:gap-4 shrink-0">
            <LanguageSwitcher variant="light" />

            <div
              className="hidden md:flex items-center gap-1.5 text-xs text-[#4B5B6B]"
              title="Live PostgreSQL & REST API connectivity check"
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  backendHealth === 'connected'
                    ? 'bg-[#15803D]'
                    : backendHealth === 'degraded'
                      ? 'bg-[#B91C1C]'
                      : 'bg-[#526271]'
                }`}
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">
                {backendHealth === 'connected'
                  ? 'Backend Connected'
                  : backendHealth === 'degraded'
                    ? 'Backend Offline'
                    : 'Checking API'}
              </span>
            </div>

            {/* Real Operational Notifications Popover */}
            <div className="relative">
              <button
                ref={notifToggleRef}
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label={t('common.notificationsLabel', { count: alerts.pending })}
                aria-expanded={notifOpen}
                className="relative p-2 text-[#4B5B6B] hover:text-[#0F1D2B] hover:bg-[#F3F6F5] rounded-md transition-colors"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                {alerts.pending > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-0.5 font-mono tabular-nums text-[10px] font-semibold bg-[#9A3412] text-white px-1 rounded"
                  >
                    {alerts.pending}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  role="region"
                  aria-label={t('common.notificationsHeading')}
                  className="absolute right-0 mt-2 w-80 bg-white border border-[#DCE3E0] rounded-lg shadow-lg p-4 z-40"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-[#E5EAE8]">
                    <span className="text-sm font-semibold text-[#0F1D2B]">
                      {t('common.notificationsHeading')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-xs text-[#4B5B6B] hover:text-[#0F1D2B]"
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                  <div className="mt-3 space-y-2.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">{t('dashboard.kpiPending')}</span>
                      <span className="font-mono tabular-nums font-semibold text-[#9A3412]">
                        {alerts.pending}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">{t('dashboard.kpiDuplicates')}</span>
                      <span className="font-mono tabular-nums font-semibold text-[#B91C1C]">
                        {alerts.duplicates}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">{t('dashboard.kpiValidationErrors')}</span>
                      <span className="font-mono tabular-nums font-semibold text-[#0F1D2B]">
                        {alerts.issues}
                      </span>
                    </div>
                  </div>
                  <div className="mt-4 pt-3 border-t border-[#E5EAE8]">
                    <Link
                      to="/verification"
                      className="block w-full text-center py-2 text-xs font-medium text-white bg-[#14533C] hover:bg-[#0F3F2D] rounded-md transition-colors"
                    >
                      {t('common.reviewQueueBtn')}
                    </Link>
                  </div>
                </div>
              )}
            </div>

            {/* User Profile + Sign Out */}
            {user && (
              <div className="flex items-center gap-3 pl-3 border-l border-[#E5EAE8]">
                <div className="hidden sm:block text-right leading-tight">
                  <p className="text-sm font-medium text-[#0F1D2B] max-w-[160px] truncate">
                    {user.fullName}
                  </p>
                  <p className="text-xs text-[#4B5B6B]">{roleLabel}</p>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  aria-label={t('common.signOut')}
                  title={t('common.signOut')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#3B4C5C] border border-[#CBD5E1] rounded-md hover:bg-[#F3F6F5] hover:text-[#0F1D2B] transition-colors whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">{t('common.signOut')}</span>
                </button>
              </div>
            )}
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto focus:outline-none"
        >
          <Suspense
            fallback={
              <div role="status" aria-live="polite" className="py-16 flex items-center justify-center text-sm text-[#4B5B6B]">
                {t('common.loadingWorkspace')}
              </div>
            }
          >
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
