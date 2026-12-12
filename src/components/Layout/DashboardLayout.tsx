import { DailySignInGate } from "@/components/attendance/DailySignInGate";
import { ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { MenuLink } from "./MenuLink";
import { useUserRole } from "@/hooks/useUserRole";
import { NoViewAccess } from "./NoViewAccess";
import { useViewPermissions } from "@/hooks/useViewPermissions";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { ChangePasswordDialog } from "@/components/Auth/ChangePasswordDialog";
import { usePhoneAppStatus } from "@/hooks/usePhoneApp";
import {
  LayoutDashboard,
  Settings,
  Users,
  LogOut,
  KeyRound,
  Smartphone,
  Menu,
  X,
  Contact,
  GitBranch,
  Wallet,
  BarChart3,
  UserCog,
  TrendingUp,
  Lightbulb,
  UsersRound,
  Layers,
  PhoneCall,
  CheckSquare,
  Award,
  FileText,
  List,
  Sliders,
  ShieldCheck,
  Building2,
  Webhook,
  MessageSquare,
  Mail,
  Send,
  Activity,
  Star,
  MessageCircle,
  Phone,
  Sparkles,
  Briefcase,
  CalendarDays,
  ExternalLink,
  Clock,
  CalendarOff,
  ClipboardCheck,
  ScanEye,
} from "lucide-react";
import { useNotification } from "@/hooks/useNotification";
import { OnboardingDialog } from "@/components/Onboarding/OnboardingDialog";
import { useFeatureAccess } from "@/hooks/useFeatureAccess";
import SubscriptionStatusBanner from "@/components/Subscription/SubscriptionStatusBanner";
import { useModuleTracking } from "@/hooks/useModuleTracking";
import { useTopModules } from "@/hooks/useTopModules";
import { NotificationBell } from "./NotificationBell";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { WorksyncLaunchButton } from "./WorksyncLaunchButton";
import { QuickDial } from "@/components/Contact/QuickDial";
import { CallbackReminderAlert } from "@/components/Contact/CallbackReminderAlert";
import { useAuth } from "@/contexts/AuthProvider";
import { useQuery } from "@tanstack/react-query";
 import { FloatingChatWidget } from "@/components/chat/FloatingChatWidget";
import { useTotalUnreadCount } from "@/hooks/useConversations";
import { IEDUP_ORG_ID } from "@/hooks/useIsIedup";
import { FERVENT_ORG_ID } from "@/hooks/useIsFervent";
import { GAMING_ORG_ID } from "@/components/Gaming/gamingStats";
import { ReportsMenu } from "@/components/Gaming/ReportsMenu";
import { AttendanceBox } from "@/components/Gaming/attendance/AttendanceBox";

interface DashboardLayoutProps {
  children: ReactNode;
}

function DashboardLayout({ children }: DashboardLayoutProps) {
  const navigate = useNavigate();
  const notify = useNotification();
  const { user, signOut } = useAuth();
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const { data: phoneApp } = usePhoneAppStatus();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const location = useLocation();
  const { isBlocked } = useViewPermissions();
  const { canAccessFeature, loading: featureAccessLoading } = useFeatureAccess();
  
  // Track module usage and get top modules
  useModuleTracking();
  const { data: topModules = [] } = useTopModules(6);
  const totalUnreadMessages = useTotalUnreadCount();

  // Fetch user profile and role data using React Query (cached)
  const { data: userData } = useQuery({
    queryKey: ["dashboard-user-data", user?.id],
    queryFn: async () => {
      if (!user?.id) return null;

      // Batch all queries together
      const [roleRes, profileRes] = await Promise.all([
        supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", user.id)
          .maybeSingle(),
        supabase
          .from("profiles")
          .select("first_name, last_name, org_id, is_platform_admin, onboarding_completed")
          .eq("id", user.id)
          .single()
      ]);

      let orgData = null;
      if (profileRes.data?.org_id) {
        const { data } = await supabase
          .from("organizations")
          .select("logo_url, name")
          .eq("id", profileRes.data.org_id)
          .single();
        orgData = data;
      }

      return {
        role: roleRes.data?.role || null,
        profile: profileRes.data,
        org: orgData,
      };
    },
    enabled: !!user?.id,
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
  });

  // Derived state from cached data
  const userRole = userData?.role || null;
  const userName = userData?.profile
    ? `${userData.profile.first_name} ${userData.profile.last_name}`
    : "";
  // "Platform admin" here means the console-only experience: no organisation
  // navigation, no notifications, no dialer. Someone who holds the platform
  // role AND works inside an organisation should get the normal app, with the
  // console reachable from the organisation switcher.
  const hasPlatformRole = userData?.profile?.is_platform_admin || false;
  const isPlatformAdmin = hasPlatformRole && !userData?.profile?.org_id;
  const orgLogo = userData?.org?.logo_url || "";
  const orgName = userData?.org?.name || "";
  const onboardingCompleted = userData?.profile?.onboarding_completed || false;
  const isIedup = userData?.profile?.org_id === IEDUP_ORG_ID;
  const isFervent = userData?.profile?.org_id === FERVENT_ORG_ID;
  const isGaming = userData?.profile?.org_id === GAMING_ORG_ID;

  // Check if user needs onboarding
  useEffect(() => {
    if (userData && !onboardingCompleted && userRole) {
      setShowOnboarding(true);
    }
  }, [userData, onboardingCompleted, userRole]);

  const handleSignOut = async () => {
    await signOut();
    notify.success("Signed out", "You've been successfully signed out");
    navigate("/login");
  };

  const isAdmin = userRole === "admin" || userRole === "super_admin";
  // Dashboard viewer: only the dashboard and reports (owner, 2026-12-09).
  const { isViewer } = useUserRole();
  const viewerPathOk = (p: string) => p === "/dashboard" || p === "/reports";
  const isManager = userRole === "admin" || userRole === "super_admin" || userRole === "sales_manager" || userRole === "support_manager";

  // Check if sections should be visible
  const showDashboardsSection = canAccessFeature("analytics") || canAccessFeature("calling") || 
    canAccessFeature("campaigns_email") || canAccessFeature("campaigns_whatsapp") || canAccessFeature("ai_insights");
  
  const showOperationsSection = canAccessFeature("campaigns_email") || canAccessFeature("contacts") || 
    canAccessFeature("pipeline_stages") || canAccessFeature("calling");
  
  const showAdminCommunicationSection = isAdmin && canAccessFeature("communications") && (
    canAccessFeature("campaigns_whatsapp") || 
    canAccessFeature("email_settings") ||
    canAccessFeature("calling") || 
    canAccessFeature("templates")
  );
  
  const showAdminMainSection = isAdmin && (
    canAccessFeature("organization_settings") || 
    canAccessFeature("pipeline_stages") || 
    canAccessFeature("calling") || 
    canAccessFeature("approval_matrix") ||
    canAccessFeature("designations") || 
    canAccessFeature("custom_fields") || 
    canAccessFeature("forms")
  );
  
  const showManagementSection = isManager && (
    canAccessFeature("users") ||
    canAccessFeature("teams") ||
    canAccessFeature("designations") ||
    canAccessFeature("approval_matrix") ||
    canAccessFeature("hr_approvals")
  );

  return (
    <div className="h-screen overflow-hidden bg-background">
      {/* Mobile header */}
      <div className="lg:hidden bg-card border-b border-border px-3 py-2 flex items-center justify-between">
        {orgLogo ? (
          <img src={orgLogo} alt="Organization Logo" className="h-8 object-contain" />
        ) : (
          <h1 className="text-lg font-semibold text-primary">In-Sync</h1>
        )}
        <div className="flex items-center gap-1">
          {!isPlatformAdmin && !isGaming && !isViewer && <QuickDial />}
          {!isPlatformAdmin && <NotificationBell />}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            {sidebarOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </Button>
        </div>
      </div>

      <div className="flex h-[calc(100vh-3rem)] lg:h-screen">
        {/* Sidebar - Dark Gradient Design */}
        <aside
          className={`
            fixed lg:sticky inset-y-0 left-0 z-50 lg:top-0 lg:h-screen
            w-56 bg-sidebar border-r border-sidebar-border
            transform transition-transform duration-200 ease-in-out
            ${sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"}
          `}
          style={{ background: 'var(--gradient-sidebar)' }}
        >
          <div className="h-full lg:h-screen flex flex-col overflow-y-auto scrollbar-hide">
            {/* Logo */}
            <div className="p-4 border-b border-sidebar-border flex flex-col items-center">
              {orgLogo ? (
                <div className="bg-white rounded-lg p-2 mb-2">
                  <img src={orgLogo} alt="Organization Logo" className="h-[100px] object-contain" />
                </div>
              ) : (
                <h1 className="text-xl font-semibold text-sidebar-primary">In-Sync</h1>
              )}
              <p className="text-base font-semibold text-sidebar-foreground truncate max-w-full">{userName}</p>
              {isGaming && !isPlatformAdmin && !isViewer && <AttendanceBox />}
            </div>

            {/* Navigation - Compact */}
            <nav className="flex-1 p-2 space-y-0.5 overflow-y-auto scrollbar-hide">
              {isViewer ? (
                <>
                  <MenuLink
                    to="/dashboard"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <LayoutDashboard size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Dashboard</span>
                  </MenuLink>
                  {isGaming ? <ReportsMenu onNavigate={() => setSidebarOpen(false)} /> : (
                    <MenuLink
                      to="/reports"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <BarChart3 size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Reports</span>
                    </MenuLink>
                  )}
                </>
              ) : (
              <>
              {/* Platform admin: only show Platform link */}
              {isPlatformAdmin && (
                <>
                  <div className="menu-head pt-3 pb-1 px-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                      Platform
                    </p>
                  </div>
                  <MenuLink
                    to="/platform-admin"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground bg-sidebar-accent text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <ShieldCheck size={16} className="shrink-0" />
                    <span>Command Center</span>
                  </MenuLink>
                </>
              )}

              {/* IEDUP-only minimal navigation: Dashboard + Pipeline + Users */}
              {!isPlatformAdmin && isIedup && (
                <>
                  <MenuLink
                    to="/dashboard"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <LayoutDashboard size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Dashboard</span>
                  </MenuLink>
                  <MenuLink
                    to="/pipeline"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <GitBranch size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Pipeline</span>
                  </MenuLink>
                  <MenuLink
                    to="/templates"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <FileText size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Templates</span>
                  </MenuLink>
                  <MenuLink
                    to="/users"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <UserCog size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Users</span>
                  </MenuLink>
                  {isAdmin && (
                    <MenuLink
                      to="/view-controller"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <ScanEye size={16} className="shrink-0 text-sidebar-muted" />
                      <span>View Controller</span>
                    </MenuLink>
                  )}
                  <MenuLink
                    to="/billing"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <Wallet size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Billing</span>
                  </MenuLink>
                </>
              )}

              {/* Fervent-only minimal navigation: Dashboard + Fervent Database + Users + Billing */}
              {!isPlatformAdmin && isFervent && (
                <>
                  <MenuLink
                    to="/dashboard"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <LayoutDashboard size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Dashboard</span>
                  </MenuLink>
                  <MenuLink
                    to="/data-repository"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <List size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Fervent Database</span>
                  </MenuLink>
                  <MenuLink
                    to="/users"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <UserCog size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Users</span>
                  </MenuLink>
                  {isAdmin && (
                    <MenuLink
                      to="/view-controller"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <ScanEye size={16} className="shrink-0 text-sidebar-muted" />
                      <span>View Controller</span>
                    </MenuLink>
                  )}
                  <MenuLink
                    to="/billing"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <Wallet size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Billing</span>
                  </MenuLink>
                </>
              )}

              {/* Regular user navigation */}
              {!isPlatformAdmin && !isIedup && !isFervent && (
                <>
              {/* Dashboards & Reports Section */}
              {showDashboardsSection && (
                <div className="menu-head pt-3 pb-1 px-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                    Dashboards
                  </p>
                </div>
              )}

              {canAccessFeature("dashboard") && (
                <MenuLink
                  to="/dashboard"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <LayoutDashboard size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Dashboard</span>
                </MenuLink>
              )}

              {isGaming && <ReportsMenu onNavigate={() => setSidebarOpen(false)} />}

              <MenuLink
                to="/calendar"
                className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                onClick={() => setSidebarOpen(false)}
              >
                <CalendarDays size={16} className="shrink-0 text-sidebar-muted" />
                <span>Calendar</span>
              </MenuLink>

              {/* Operations Section */}
              {showOperationsSection && (
                <div className="menu-head pt-3 pb-1 px-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                    Operations
                  </p>
                </div>
              )}

              {canAccessFeature("pipeline_stages") && (
                <MenuLink
                  to="/pipeline"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <GitBranch size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Pipeline</span>
                </MenuLink>
              )}

              {isGaming && (
                <MenuLink
                  to="/call-logs"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <PhoneCall size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Call Logs</span>
                </MenuLink>
              )}

              {canAccessFeature("contacts") && (
                <MenuLink
                  to="/contacts"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <Contact size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Contacts</span>
                </MenuLink>
              )}

              {isAdmin && canAccessFeature("ai_calling") && (
                <MenuLink
                  to="/ai-calling"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <Sparkles size={16} className="shrink-0 text-sidebar-muted" />
                  <span>AI Calling</span>
                </MenuLink>
              )}

              {(canAccessFeature("campaigns_whatsapp") || canAccessFeature("campaigns_email")) && (
                <>
                  <div className="menu-head pt-3 pb-1 px-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                      Campaigns
                    </p>
                  </div>
                  {canAccessFeature("campaigns_whatsapp") && (
                    <a
                      href="https://wa.in-sync.co.in"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <MessageSquare size={16} className="shrink-0 text-sidebar-muted" />
                      <span>WhatsApp</span>
                      <ExternalLink size={12} className="ml-auto shrink-0 text-sidebar-muted opacity-50" />
                    </a>
                  )}
                  {canAccessFeature("campaigns_email") && (
                    <a
                      href="https://email.in-sync.co.in"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Mail size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Email</span>
                      <ExternalLink size={12} className="ml-auto shrink-0 text-sidebar-muted opacity-50" />
                    </a>
                  )}
                </>
              )}

               {canAccessFeature("communications") && (
               <MenuLink
                 to="/chat"
                 className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-sm transition-colors ${
                   totalUnreadMessages > 0
                     ? "bg-sidebar-accent text-sidebar-primary font-semibold"
                     : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary"
                 }`}
                 onClick={() => setSidebarOpen(false)}
               >
                 <MessageCircle
                   size={16}
                   className={`shrink-0 ${totalUnreadMessages > 0 ? "text-sidebar-primary" : "text-sidebar-muted"}`}
                 />
                 <span>Messages</span>
                 {totalUnreadMessages > 0 && (
                   <span className="ml-auto inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-destructive text-destructive-foreground text-[10px] font-bold">
                     {totalUnreadMessages > 99 ? "99+" : totalUnreadMessages}
                   </span>
                 )}
               </MenuLink>
               )}

              {canAccessFeature("templates") && (
                <MenuLink
                  to="/templates"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <FileText size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Templates</span>
                </MenuLink>
              )}

              {/* HR Section */}
              {((canAccessFeature("attendance") && !isGaming) || canAccessFeature("leave_management")) && (
                <div className="menu-head pt-3 pb-1 px-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                    HR
                  </p>
                </div>
              )}
              {canAccessFeature("attendance") && !isGaming && (
                <MenuLink
                  to="/attendance"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <Clock size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Attendance</span>
                </MenuLink>
              )}
              {canAccessFeature("leave_management") && (
                <MenuLink
                  to="/leave"
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                  onClick={() => setSidebarOpen(false)}
                >
                  <CalendarOff size={16} className="shrink-0 text-sidebar-muted" />
                  <span>Leave</span>
                </MenuLink>
              )}

              {canAccessFeature("clients") && (
                <>
                  <div className="menu-head pt-3 pb-1 px-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                      Clients
                    </p>
                  </div>

                  <MenuLink
                    to="/clients"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                    onClick={() => setSidebarOpen(false)}
                  >
                    <Briefcase size={16} className="shrink-0 text-sidebar-muted" />
                    <span>Clients</span>
                  </MenuLink>
                </>
              )}

              {showManagementSection && (
                <>
                  <div className="menu-head pt-3 pb-1 px-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                      Management
                    </p>
                  </div>
                  {canAccessFeature("users") && (
                    <MenuLink
                      to="/users"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <UserCog size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Users</span>
                    </MenuLink>
                  )}
                  {isAdmin && (
                    <MenuLink
                      to="/view-controller"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <ScanEye size={16} className="shrink-0 text-sidebar-muted" />
                      <span>View Controller</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("teams") && (
                    <MenuLink
                      to="/teams"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <UsersRound size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Teams</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("designations") && (
                    <MenuLink
                      to="/admin/designations"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Award size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Designations</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("hr_approvals") && !isGaming && (
                    <MenuLink
                      to="/hr-approvals"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <ClipboardCheck size={16} className="shrink-0 text-sidebar-muted" />
                      <span>HR Approvals</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("hr_approvals") && (isAdmin || !isGaming) && (
                    <MenuLink
                      to="/admin/attendance-report"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <BarChart3 size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Attendance Report</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("hr_approvals") && !isGaming && (
                    <MenuLink
                      to="/admin/sdr-test"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Briefcase size={16} className="shrink-0 text-sidebar-muted" />
                      <span>SDR Test</span>
                    </MenuLink>
                  )}
                  {canAccessFeature("approval_matrix") && (
                    <MenuLink
                      to="/admin/approval-matrix"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <CheckSquare size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Approvals</span>
                    </MenuLink>
                  )}
                </>
              )}


              {isAdmin && (
                <>
                  {showAdminMainSection && (
                    <div className="menu-head pt-3 pb-1 px-2">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                        Admin
                      </p>
                    </div>
                  )}

                  {canAccessFeature("pipeline_stages") && (
                    <MenuLink
                      to="/admin/pipeline-stages"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Layers size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Stages</span>
                    </MenuLink>
                  )}

                  {canAccessFeature("calling") && (
                    <MenuLink
                      to="/admin/call-dispositions"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <PhoneCall size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Dispositions</span>
                    </MenuLink>
                  )}

                  {canAccessFeature("custom_fields") && (
                    <MenuLink
                      to="/admin/custom-fields"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Sliders size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Fields</span>
                    </MenuLink>
                  )}

                  {canAccessFeature("forms") && (
                    <MenuLink
                      to="/admin/forms"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <FileText size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Forms</span>
                    </MenuLink>
                  )}

                  {canAccessFeature("organization_settings") && (
                    <MenuLink
                      to="/admin"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Building2 size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Settings</span>
                    </MenuLink>
                  )}

                  {userRole === "admin" && (
                    <MenuLink
                      to="/admin/data-protection"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <ShieldCheck size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Data Protection</span>
                    </MenuLink>
                  )}

                  {showAdminCommunicationSection && (
                    <div className="menu-head pt-3 pb-1 px-2">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                        Comms
                      </p>
                    </div>
                  )}

                  {canAccessFeature("communications") && (canAccessFeature("campaigns_whatsapp") || canAccessFeature("email_settings") || canAccessFeature("calling")) && (
                    <MenuLink
                      to="/admin/communication-settings"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Settings size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Comm Settings</span>
                    </MenuLink>
                  )}

                  {userRole === "admin" && canAccessFeature("communications") && (
                    <MenuLink
                      to="/apollo-settings"
                      className="flex items-center gap-2 px-2 py-1.5 pl-6 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Sparkles size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Apollo</span>
                    </MenuLink>
                  )}

                </>
              )}

              {isAdmin && (
                <>
                  {canAccessFeature("connectors") && (
                    <div className="menu-head pt-3 pb-1 px-2">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-sidebar-primary">
                        Integrations
                      </p>
                    </div>
                  )}

                  {canAccessFeature("connectors") && (
                    <MenuLink
                      to="/admin/connectors"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Webhook size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Webhooks</span>
                    </MenuLink>
                  )}

                  {canAccessFeature("connectors") && (
                    <MenuLink
                      to="/admin/outbound-webhooks"
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary transition-colors"
                      onClick={() => setSidebarOpen(false)}
                    >
                      <Send size={16} className="shrink-0 text-sidebar-muted" />
                      <span>Outbound</span>
                    </MenuLink>
                  )}


                </>
              )}
                </>
              )}

              </>
              )}

              {/* Ajimos callers have no Work-Sync access (owner, 2026-12-11). */}
              {!isViewer && (!isGaming || isManager) && <WorksyncLaunchButton onNavigate={() => setSidebarOpen(false)} />}
            </nav>

            {/* Sign out - Compact */}
            <div className="p-2 border-t border-sidebar-border">
              {phoneApp?.enabled && (
                <Button
                  asChild
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary"
                >
                  <Link to="/phone-app" onClick={() => setSidebarOpen(false)}>
                    <Smartphone size={16} className="mr-2 text-sidebar-muted" />
                    Phone app
                  </Link>
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary"
                onClick={() => { setSidebarOpen(false); setChangePasswordOpen(true); }}
              >
                <KeyRound size={16} className="mr-2 text-sidebar-muted" />
                Change Password
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-primary"
                onClick={handleSignOut}
              >
                <LogOut size={16} className="mr-2 text-sidebar-muted" />
                Sign Out
              </Button>
            </div>
          </div>
        </aside>

        <ChangePasswordDialog
          open={changePasswordOpen}
          onOpenChange={setChangePasswordOpen}
          email={user?.email}
          onChanged={async () => {
            await signOut();
            notify.success("Password changed", "Please sign in again with your new password");
            navigate("/login");
          }}
        />

        {/* Overlay for mobile */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 bg-black/50 z-40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Main content - Compact */}
        <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Desktop header: organisation switcher on the left, alerts right */}
          {!isPlatformAdmin && (
            <div className="hidden lg:flex items-center justify-between gap-2 px-4 py-2 border-b border-border bg-card shrink-0">
              <OrgSwitcher />
              <NotificationBell />
            </div>
          )}
          {!isPlatformAdmin && <SubscriptionStatusBanner />}
          <div className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-4 lg:p-6">
            {isBlocked(location.pathname) || (isViewer && !viewerPathOk(location.pathname)) ? <NoViewAccess /> : isViewer ? children : <DailySignInGate>{children}</DailySignInGate>}
          </div>
        </main>
      </div>
      
      {/* Onboarding Dialog */}
      {!isPlatformAdmin && userData && showOnboarding && userRole && (
        <OnboardingDialog
          open={showOnboarding}
          userRole={userRole}
          onComplete={() => setShowOnboarding(false)}
        />
      )}

      {/* Callback Reminder Alert */}
      {!isPlatformAdmin && <CallbackReminderAlert />}

       {/* Floating Chat Widget */}
       {/* Ajimos does not use the chat button. */}
      {userData && !isGaming && !isPlatformAdmin && canAccessFeature("communications") && <FloatingChatWidget />}
    </div>
  );
}

export default DashboardLayout;
export { DashboardLayout };
