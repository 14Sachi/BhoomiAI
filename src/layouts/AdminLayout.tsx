import React, { useEffect, useState } from 'react';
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
import { BhoomiLogo, formatRoleLabel } from '../components/StatusText.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { bhoomiApi } from '../services/api.ts';

interface NavItem {
  to: string;
  label: string;
  icon: React.ReactNode;
  roles?: Array<'administrator' | 'officer' | 'reviewer'>;
}

const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" /> },
  {
    to: '/upload',
    label: 'Upload Documents',
    icon: <Upload className="w-4 h-4" />,
    roles: ['administrator', 'officer'],
  },
  { to: '/verification', label: 'Verification Queue', icon: <CheckSquare className="w-4 h-4" /> },
  { to: '/records', label: 'Land Records', icon: <Database className="w-4 h-4" /> },
  { to: '/history', label: 'Processing History', icon: <FileClock className="w-4 h-4" /> },
  { to: '/audit', label: 'Audit Logs', icon: <ShieldCheck className="w-4 h-4" /> },
  { to: '/settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> },
];

function getRouteMeta(pathname: string): { title: string; crumbs: string[] } {
  if (pathname === '/') return { title: 'Administrative Dashboard', crumbs: ['BhoomiAI', 'Dashboard'] };
  if (pathname === '/upload') return { title: 'Upload Documents', crumbs: ['BhoomiAI', 'Upload Documents'] };
  if (pathname === '/verification') return { title: 'Verification Queue', crumbs: ['BhoomiAI', 'Verification Queue'] };
  if (pathname.startsWith('/verification/')) {
    const id = pathname.split('/')[2];
    return {
      title: `Verify Record #${id}`,
      crumbs: ['BhoomiAI', 'Verification Queue', `Record #${id}`],
    };
  }
  if (pathname === '/records') return { title: 'Land Records Repository', crumbs: ['BhoomiAI', 'Land Records'] };
  if (pathname.startsWith('/records/')) {
    const id = pathname.split('/')[2];
    return {
      title: `Land Record #${id}`,
      crumbs: ['BhoomiAI', 'Land Records', `Record #${id}`],
    };
  }
  if (pathname === '/history') return { title: 'Processing History', crumbs: ['BhoomiAI', 'Processing History'] };
  if (pathname === '/audit') return { title: 'Audit Logs', crumbs: ['BhoomiAI', 'Audit Logs'] };
  if (pathname === '/settings') return { title: 'System Settings', crumbs: ['BhoomiAI', 'Settings'] };
  return { title: 'BhoomiAI', crumbs: ['BhoomiAI'] };
}

export function AdminLayout() {
  const { user, logout } = useAuth();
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

  const meta = getRouteMeta(location.pathname);

  useEffect(() => {
    setMobileMenuOpen(false);
    setNotifOpen(false);
  }, [location.pathname]);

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

  return (
    <div className="min-h-screen flex bg-[#F6F8F7] text-[#0F1D2B]">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white border-r border-[#DCE3E0]">
        <div className="h-16 px-5 flex items-center border-b border-[#E5EAE8]">
          <Link to="/" className="focus-visible:outline-2 rounded">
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
                <span>{item.label}</span>
              </span>
              {item.to === '/verification' && alerts.pending > 0 && (
                <span className="font-mono tabular-nums text-xs font-semibold text-[#B45309]">
                  {alerts.pending}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="px-4 py-4 border-t border-[#E5EAE8] text-xs text-[#5A6A79] leading-relaxed">
          <p className="font-medium text-[#2C3E50]">Digital Land Administration</p>
          <p className="mt-1">
            Assists authorized officers with OCR digitization and validation. Does not confer legal title.
          </p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0F1D2B]/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[82vw] bg-white h-full flex flex-col border-r border-[#DCE3E0]">
            <div className="h-16 px-4 flex items-center justify-between border-b border-[#E5EAE8]">
              <BhoomiLogo />
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-[#4B5B6B] hover:text-[#0F1D2B] rounded-md"
              >
                <X className="w-5 h-5" />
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
                    <span>{item.label}</span>
                  </span>
                  {item.to === '/verification' && alerts.pending > 0 && (
                    <span className="font-mono tabular-nums text-xs font-semibold text-[#B45309]">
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
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 text-[#3B4C5C] hover:text-[#0F1D2B] rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <nav aria-label="Breadcrumb" className="hidden sm:flex items-center gap-1.5 text-xs text-[#64748B]">
                {meta.crumbs.map((crumb, idx) => (
                  <React.Fragment key={crumb}>
                    {idx > 0 && <span aria-hidden="true">/</span>}
                    <span className={idx === meta.crumbs.length - 1 ? 'text-[#334155]' : ''}>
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

          {/* Right Zone: Backend Status + Notifications + Logged-in User */}
          <div className="flex items-center gap-4 shrink-0">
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
                      : 'bg-[#94A3B8]'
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
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                aria-label={`Notifications (${alerts.pending} pending verification)`}
                aria-expanded={notifOpen}
                className="relative p-2 text-[#4B5B6B] hover:text-[#0F1D2B] hover:bg-[#F3F6F5] rounded-md transition-colors"
              >
                <Bell className="w-4 h-4" />
                {alerts.pending > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 font-mono tabular-nums text-[10px] font-semibold bg-[#B45309] text-white px-1 rounded">
                    {alerts.pending}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 bg-white border border-[#DCE3E0] rounded-lg shadow-lg p-4 z-40">
                  <div className="flex items-center justify-between pb-2 border-b border-[#E5EAE8]">
                    <span className="text-sm font-semibold text-[#0F1D2B]">Queue Alerts</span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-xs text-[#64748B] hover:text-[#0F1D2B]"
                    >
                      Close
                    </button>
                  </div>
                  <div className="mt-3 space-y-2.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">Pending human verification</span>
                      <span className="font-mono tabular-nums font-semibold text-[#B45309]">
                        {alerts.pending}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">Potential duplicate flags</span>
                      <span className="font-mono tabular-nums font-semibold text-[#B91C1C]">
                        {alerts.duplicates}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#4B5B6B]">Validation issues open</span>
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
                      Open Verification Queue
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
                  <p className="text-xs text-[#5A6A79]">{formatRoleLabel(user.role)}</p>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  aria-label="Sign out"
                  title="Sign out"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#3B4C5C] border border-[#CBD5E1] rounded-md hover:bg-[#F3F6F5] hover:text-[#0F1D2B] transition-colors whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Sign Out</span>
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
