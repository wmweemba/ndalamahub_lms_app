import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  LayoutDashboard,
  Banknote,
  Building2,
  Users,
  Package,
  BarChart3,
  Settings,
  LifeBuoy,
  Shield,
  Menu,
  X,
  LogOut,
  UserCircle,
} from 'lucide-react';
import { authService } from '@/services/authService';
import api from '@/utils/api';
import {
  getCurrentUser,
  canAccessCompanies,
  canAccessReports,
  canAccessSettings,
  canAccessProductsNav,
  canAccessCollateralNav,
  ROLES,
} from '@/utils/roleUtils';
import { SubscriptionBanner } from '@/components/layout/SubscriptionBanner';
import { Toaster } from '@/components/ui/sonner';

const LENDER_STAFF_ROLES = [ROLES.LENDER_ADMIN, ROLES.LENDER_OFFICER];

const ROLE_LABELS = {
  [ROLES.PLATFORM_ADMIN]: 'Platform Admin',
  [ROLES.LENDER_ADMIN]: 'Lender Admin',
  [ROLES.LENDER_OFFICER]: 'Lender Officer',
  [ROLES.EMPLOYER_ADMIN]: 'Employer Admin',
  [ROLES.EMPLOYER_HR]: 'Employer HR',
  [ROLES.BORROWER]: 'Borrower',
};

function getNavItems(role, isDirectModel, modelPending = false) {
  const isBorrower = role === ROLES.BORROWER;

  if (isBorrower) {
    return [
      { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { to: '/loans', label: 'Loans', icon: Banknote },
      { to: '/support', label: 'Support', icon: LifeBuoy },
    ];
  }

  const items = [
    { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/loans', label: 'Loans', icon: Banknote },
  ];
  // Direct-model lender staff get a Customers surface instead of Companies
  // (there are no employer clients to manage under the direct model);
  // employer-model lenders and platform_admin see Companies exactly as before.
  if (LENDER_STAFF_ROLES.includes(role) && modelPending) {
    // lendingModel not known yet: neutral placeholder instead of guessing
    items.push({ skeleton: true, to: '__model-skeleton' });
  } else if (LENDER_STAFF_ROLES.includes(role) && isDirectModel) {
    items.push({ to: '/customers', label: 'Customers', icon: Users });
  } else if (canAccessCompanies(role)) {
    items.push({ to: '/companies', label: 'Companies', icon: Building2 });
  }
  if (canAccessProductsNav(role)) items.push({ to: '/products', label: 'Products', icon: Package });
  if (canAccessCollateralNav(role)) items.push({ to: '/collateral', label: 'Collateral', icon: Shield });
  if (canAccessReports(role)) items.push({ to: '/reports', label: 'Reports', icon: BarChart3 });
  if (canAccessSettings(role)) items.push({ to: '/settings', label: 'Settings', icon: Settings });
  items.push({ to: '/support', label: 'Support', icon: LifeBuoy });
  return items;
}

function NavSkeleton() {
  return (
    <div aria-hidden="true" data-testid="nav-skeleton" className="flex items-center gap-3 px-3 py-2">
      <div className="w-5 h-5 shrink-0 rounded bg-muted animate-pulse" />
      <div className="h-4 w-24 rounded bg-muted animate-pulse hidden lg:block" />
    </div>
  );
}

function SidebarNavLink({ to, label, Icon, onClick, rail = false }) {
  const IconComponent = Icon;
  return (
    <NavLink
      to={to}
      onClick={onClick}
      title={label}
      aria-label={rail ? label : undefined}
      className={({ isActive }) =>
        `flex items-center gap-3 px-3 py-2 text-sm rounded-[10px] ${rail ? 'md:justify-center lg:justify-start' : ''} ${
          isActive
            ? 'bg-nh-sage text-foreground font-medium'
            : 'text-sidebar-foreground hover:bg-nh-sage/40'
        }`
      }
    >
      <IconComponent className="w-5 h-5 shrink-0" />
      <span className={rail ? 'sr-only lg:not-sr-only' : undefined}>{label}</span>
    </NavLink>
  );
}

function Sidebar({ navItems, currentUser, onLogout }) {
  return (
    <aside className="hidden md:flex md:flex-col md:w-16 lg:w-[220px] shrink-0 bg-sidebar border-r border-sidebar-border h-screen sticky top-0">
      <div className="px-4 py-5 flex md:justify-center lg:justify-start">
        <img
          src="/brand/svg/NdalamaHub-lockup-horizontal-light.svg"
          alt="NdalamaHub"
          className="h-8 hidden lg:block"
        />
        <img src="/brand/svg/NdalamaHub-icon.svg" alt="NdalamaHub" className="h-8 w-8 lg:hidden" />
      </div>
      <nav className="flex-1 px-3 space-y-1 overflow-y-auto">
        {navItems.map((item) =>
          item.skeleton ? (
            <NavSkeleton key={item.to} />
          ) : (
            <SidebarNavLink key={item.to} to={item.to} label={item.label} Icon={item.icon} rail />
          )
        )}
      </nav>
      <div className="px-3 lg:px-4 py-4 border-t border-sidebar-border">
        <p className="text-sm font-medium text-foreground truncate hidden lg:block">
          {currentUser.firstName || currentUser.username}
        </p>
        <p className="text-xs text-muted-foreground mb-3 hidden lg:block">
          {ROLE_LABELS[currentUser.role] || currentUser.role}
        </p>
        <NavLink
          to="/account"
          title="Change password"
          aria-label="Change password"
          className="flex items-center gap-2 text-sm text-sidebar-foreground hover:text-foreground mb-2 md:justify-center lg:justify-start"
        >
          <UserCircle className="w-5 h-5 lg:w-4 lg:h-4 shrink-0" />
          <span className="sr-only lg:not-sr-only">Change password</span>
        </NavLink>
        <button
          onClick={onLogout}
          title="Log out"
          aria-label="Log out"
          className="flex items-center gap-2 text-sm text-sidebar-foreground hover:text-foreground md:justify-center lg:justify-start md:w-full lg:w-auto"
        >
          <LogOut className="w-5 h-5 lg:w-4 lg:h-4 shrink-0" />
          <span className="sr-only lg:not-sr-only">Log out</span>
        </button>
      </div>
    </aside>
  );
}

function MobileTopBar({ navItems, currentUser, onLogout }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="md:hidden">
      <div className="flex items-center justify-between h-14 px-4 bg-sidebar border-b border-sidebar-border">
        <div className="flex items-center gap-2">
          <img src="/brand/svg/NdalamaHub-icon.svg" alt="" className="h-6 w-6" />
          <img src="/brand/svg/NdalamaHub-wordmark-only.svg" alt="NdalamaHub" className="h-4" />
        </div>
        <button
          onClick={() => setOpen((v) => !v)}
          className="p-2 -mr-2 text-sidebar-foreground"
          aria-label={open ? 'Close menu' : 'Open menu'}
        >
          {open ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>
      {open && (
        <div className="bg-sidebar border-b border-sidebar-border px-3 py-3 space-y-1">
          <div className="px-3 py-2 text-sm text-sidebar-foreground border-b border-sidebar-border mb-2">
            {currentUser.firstName || currentUser.username} · {ROLE_LABELS[currentUser.role] || currentUser.role}
          </div>
          {navItems.map((item) =>
            item.skeleton ? (
              <NavSkeleton key={item.to} />
            ) : (
              <SidebarNavLink
                key={item.to}
                to={item.to}
                label={item.label}
                Icon={item.icon}
                onClick={() => setOpen(false)}
              />
            )
          )}
          <NavLink
            to="/account"
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 px-3 py-2 text-sm rounded-[10px] text-sidebar-foreground hover:bg-nh-sage/40"
          >
            <UserCircle className="w-5 h-5 shrink-0" />
            <span>Change password</span>
          </NavLink>
          <button
            onClick={onLogout}
            className="flex items-center gap-2 w-full px-3 py-2 text-sm text-sidebar-foreground hover:text-foreground"
          >
            <LogOut className="w-4 h-4" />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

function BorrowerTopBar({ onLogout }) {
  return (
    <div className="md:hidden flex items-center justify-between h-14 px-4 bg-sidebar border-b border-sidebar-border">
      <div className="flex items-center gap-2">
        <img src="/brand/svg/NdalamaHub-icon.svg" alt="" className="h-6 w-6" />
        <img src="/brand/svg/NdalamaHub-wordmark-only.svg" alt="NdalamaHub" className="h-4" />
      </div>
      <div className="flex items-center gap-1">
        <NavLink
          to="/account"
          className="p-2 text-sidebar-foreground"
          aria-label="My account"
        >
          <UserCircle className="w-5 h-5" />
        </NavLink>
        <button
          onClick={onLogout}
          className="p-2 text-sidebar-foreground"
          aria-label="Log out"
        >
          <LogOut className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}

function BorrowerBottomNav({ navItems }) {
  return (
    <nav
      aria-label="Bottom navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 bg-card border-t border-border flex z-40 pb-[env(safe-area-inset-bottom)]"
    >
      {navItems.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          className={({ isActive }) =>
            `flex-1 flex flex-col items-center justify-center gap-1 py-2 min-h-[44px] ${
              isActive ? 'text-nh-accent' : 'text-muted-foreground'
            }`
          }
        >
          <item.icon className="w-5 h-5" />
          <span className="text-[12px]">{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export default function AppLayout() {
  const navigate = useNavigate();
  const currentUser = getCurrentUser();
  const isBorrower = currentUser?.role === ROLES.BORROWER;
  const isLenderStaff = LENDER_STAFF_ROLES.includes(currentUser?.role);

  // Cached (not refetched per render/route) — only lender staff need this,
  // since only they can be on the direct model and see the Customers nav item.
  const { data: profile, isError: profileError } = useQuery({
    queryKey: ['current-user-profile'],
    queryFn: () => api.get('/auth/me').then((res) => res.data.data.user),
    staleTime: 60 * 60 * 1000,
    enabled: !!currentUser && isLenderStaff,
  });

  const isDirectModel = profile?.company?.lendingModel === 'direct';
  // Until /auth/me resolves we don't know the model: show skeleton, not a guess.
  // On error fall back to the employer-model nav (previous behaviour).
  const modelPending = isLenderStaff && !profile && !profileError;
  const navItems = getNavItems(currentUser?.role, isDirectModel, modelPending);

  const handleLogout = async () => {
    await authService.logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen flex bg-background">
      <Sidebar navItems={navItems} currentUser={currentUser} onLogout={handleLogout} />
      <div className="flex-1 flex flex-col min-w-0">
        {isBorrower ? (
          <>
            <BorrowerTopBar onLogout={handleLogout} />
            <BorrowerBottomNav navItems={navItems} />
          </>
        ) : (
          <MobileTopBar navItems={navItems} currentUser={currentUser} onLogout={handleLogout} />
        )}
        <main className={`flex-1 max-w-7xl w-full mx-auto px-3 sm:px-4 lg:px-6 py-4 sm:py-6 ${isBorrower ? 'pb-24 md:pb-6' : ''}`}>
          <SubscriptionBanner />
          <Outlet />
        </main>
      </div>
      <Toaster richColors position="top-right" />
    </div>
  );
}
