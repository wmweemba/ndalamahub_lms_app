import { useSearchParams } from 'react-router-dom';
import { Card } from '@/components/ui/card';
import { getCurrentUser } from '@/utils/roleUtils';
import UserManagement from '@/components/settings/UserManagement';
import CompanySettings from '@/components/settings/CompanySettings';
import PlatformOverview from '@/components/settings/PlatformOverview';
import SubscriptionManagement from '@/components/settings/SubscriptionManagement';
import LenderSubscriptionPanel from '@/components/billing/LenderSubscriptionPanel';
import ActivityLog from '@/components/settings/ActivityLog';
import {
  Users,
  Building2,
  Settings as SettingsIcon,
  CreditCard,
  Wallet,
  History,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';

export default function SettingsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  // getCurrentUser() reads the in-memory cache; this page only renders behind
  // ProtectedRoute, which guarantees it is hydrated.
  const currentUser = getCurrentUser();

  const hasPermission = (requiredRole) => {
    if (!currentUser) return false;
    const roleHierarchy = {
      'platform_admin': 6,
      'lender_admin': 5,
      'lender_officer': 4,
      'employer_admin': 3,
      'employer_hr': 2,
      'borrower': 1
    };
    return roleHierarchy[currentUser.role] >= roleHierarchy[requiredRole];
  };

  const isLenderAdmin = currentUser?.role === 'lender_admin';

  const tabs = [
    {
      id: 'users',
      label: 'User Management',
      icon: Users,
      description: 'Manage users, roles, and permissions',
      requiredRole: 'employer_hr'
    },
    {
      id: 'company',
      label: isLenderAdmin ? 'Company profile' : 'Company Settings',
      icon: Building2,
      description: isLenderAdmin
        ? 'Your company details, plan and lending rules'
        : 'Configure company preferences and loan settings',
      requiredRole: 'employer_admin',
      // platform_admin manages lenders on the Companies page.
      hiddenForRoles: ['platform_admin']
    },
    {
      id: 'system',
      label: 'Platform overview',
      icon: SettingsIcon,
      description: 'Platform-wide numbers and integration status',
      requiredRole: 'platform_admin'
    },
    {
      id: 'subscription',
      label: 'Subscription',
      icon: Wallet,
      description: 'View your access period and pay your subscription',
      // Exact role match: hasPermission is hierarchical and would admit platform_admin.
      exactRole: 'lender_admin'
    },
    {
      id: 'activity',
      label: 'Activity',
      icon: History,
      description: 'Who changed what, and when',
      exactRole: ['lender_admin', 'platform_admin']
    },
    {
      id: 'billing',
      label: 'Billing',
      icon: CreditCard,
      description: 'Manage lender subscription and trial status',
      requiredRole: 'platform_admin'
    }
  ];

  const isTabAvailable = (tab) => {
    if (tab.hiddenForRoles?.includes(currentUser?.role)) return false;
    if (tab.exactRole) {
      const roles = Array.isArray(tab.exactRole) ? tab.exactRole : [tab.exactRole];
      return roles.includes(currentUser?.role);
    }
    return hasPermission(tab.requiredRole);
  };

  const availableTabs = tabs.filter(isTabAvailable);

  // ?tab= is the single source of truth (deep links and browser back work).
  // Unknown or unavailable values count as "no section chosen".
  const requested = searchParams.get('tab');
  const chosen = availableTabs.find((t) => t.id === requested) || null;
  // md+ always shows a section; phone shows the list when none is chosen.
  const activeTab = chosen ? chosen.id : availableTabs[0]?.id || '';

  const openTab = (id) => setSearchParams({ tab: id });
  const backToList = () => setSearchParams({});

  const renderTabContent = () => {
    switch (activeTab) {
      case 'company':
        return <CompanySettings />;
      case 'system':
        return <PlatformOverview />;
      case 'billing':
        return <SubscriptionManagement />;
      case 'subscription':
        return <LenderSubscriptionPanel />;
      case 'activity':
        return <ActivityLog />;
      case 'users':
      default:
        return <UserManagement />;
    }
  };

  if (!currentUser) {
    return (
      <div className="p-8 flex items-center justify-center min-h-96">
        <div className="text-center">
          <div className="h-8 w-8 rounded-full border-2 border-border border-t-foreground animate-spin mx-auto mb-4" />
          <p className="text-sm text-muted-foreground">Loading settings...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-full">
      <header className={`mb-6 md:mb-8 ${chosen ? 'hidden md:block' : ''}`}>
        <h1 className="text-[22px] font-medium text-foreground">Settings</h1>
        <p className="text-sm text-muted-foreground mt-2">Manage your application settings and preferences</p>
      </header>

      {availableTabs.length === 0 ? (
        <Card className="p-8 text-center rounded-2xl">
          <div className="text-muted-foreground">
            <SettingsIcon className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
            <h3 className="text-base font-medium text-foreground mb-2">No settings available</h3>
            <p className="text-sm">You don't have permission to access any settings sections.</p>
          </div>
        </Card>
      ) : (
        <div className="flex flex-col md:flex-row gap-6 max-w-full">
          {/* Section list: full width on phone, w-56 rail from md. Hidden on phone once a section is open. */}
          <div className={`w-full md:w-56 md:shrink-0 ${chosen ? 'hidden md:block' : ''}`}>
            <Card className="p-2 md:p-3 rounded-2xl">
              <nav className="space-y-1" aria-label="Settings sections">
                {availableTabs.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => openTab(tab.id)}
                      aria-current={isActive ? 'page' : undefined}
                      className={`w-full flex items-start px-3 py-3 rounded-[10px] text-left transition-colors ${
                        isActive
                          ? 'md:bg-nh-sage text-foreground font-medium'
                          : 'text-muted-foreground hover:bg-nh-sage/40'
                      }`}
                    >
                      <Icon className="w-5 h-5 mr-3 mt-0.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-foreground">{tab.label}</div>
                        <div className="hidden xl:block text-xs text-muted-foreground mt-1 line-clamp-2">
                          {tab.description}
                        </div>
                      </div>
                      <ChevronRight className="w-4 h-4 mt-1 shrink-0 text-muted-foreground md:hidden" />
                    </button>
                  );
                })}
              </nav>
            </Card>
          </div>

          {/* Content: on phone only when a section is chosen */}
          <div className={`@container min-w-0 flex-1 ${chosen ? '' : 'hidden md:block'}`}>
            {chosen && (
              <button
                type="button"
                onClick={backToList}
                className="md:hidden flex items-center mb-4 text-sm font-medium text-foreground hover:text-muted-foreground"
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                Settings
              </button>
            )}
            {renderTabContent()}
          </div>
        </div>
      )}
    </div>
  );
}
