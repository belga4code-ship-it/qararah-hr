import { usesManagerMenu, workspaceMenu } from "@/lib/workspace-display";
import Link from "next/link";
import Image from "next/image";
import type { ReactNode } from "react";
import LogoutButton from "@/components/LogoutButton";
import MobileWorkspaceNavigation from "@/components/MobileWorkspaceNavigation";
import EmployeeQuickSearch from "@/components/EmployeeQuickSearch";
import EmployeeSidebarNavigation from "@/components/EmployeeSidebarNavigation";
import { createClient } from "@/lib/supabase/server";
import { qararahReportReader } from "@/lib/qararah-report-access";

const catalogAdminUrl = "https://qararah-catalog.onrender.com/catalog-admin?utm_source=chatgpt.com";

const navigation = [
  { label: "مركز قيادة المبيعات", href: "/qararah365/command", icon: "▥", breadcrumb: "مركز قيادة المبيعات" },
  { label: "أداء مندوبي المبيعات", href: "/qararah365/reps", icon: "◉", breadcrumb: "أداء مندوبي المبيعات" },
  { label: "قرارة للتقارير الإدارية", href: "/whatsapp-reports", icon: "▣", breadcrumb: "قرارة للتقارير الإدارية" },
  { label: "مزامنة الفروع", href: "/qararah365/sync", icon: "↻", breadcrumb: "مزامنة الفروع" },
  { label: "تقرير المدير", href: "/qararah365/management", icon: "▤", breadcrumb: "تقرير المدير" },
  { label: "تحليل الربحية", href: "/qararah365/profit", icon: "◈", breadcrumb: "تحليل الربحية" },
  { label: "محاكاة التسعير", href: "/qararah365/pricing", icon: "◈", breadcrumb: "محاكاة التسعير" },
  { label: "إدارة المخزون", href: "/qararah365/stock", icon: "▦", breadcrumb: "إدارة المخزون" },
  { label: "تحليل المخزون والتوصيات", href: "/qararah365/inventory-analysis", icon: "◫", breadcrumb: "تحليل المخزون والتوصيات" },
  { label: "متابعة المديونيات", href: "/qararah365/debts", icon: "▤", breadcrumb: "متابعة المديونيات" },
  { label: "مديونية وتحصيل مجموعات العملاء", href: "/qararah365/group-collections", icon: "▤", breadcrumb: "مديونية وتحصيل مجموعات العملاء" },
  { label: "تحليل المبيعات", href: "/qararah365", icon: "▥", breadcrumb: "تحليل المبيعات" },
  { label: "الرئيسية", href: "/", icon: "⌂", breadcrumb: "الرئيسية" },
  { label: "كتالوج قرارة", href: catalogAdminUrl, icon: "▦" },
  { label: "الموظفون", href: "/employees", icon: "♙", breadcrumb: "الموظفون" },
  { label: "الحضور والانصراف", href: "/attendance", icon: "◷", breadcrumb: "الحضور والانصراف" },
  { label: "حضور بصمتي", href: "/my-attendance", icon: "◷", breadcrumb: "حضور بصمتي" },
  { label: "الطلبات والقرارات", href: "/effects", icon: "▤", breadcrumb: "الطلبات والقرارات" },
  { label: "متابعة المديونيات", href: "/collections", icon: "د.ل", breadcrumb: "متابعة المديونيات" },
  { label: "الرواتب", href: "/payroll", icon: "د.ل", breadcrumb: "الرواتب" },
  { label: "أهدافي", href: "/goals", icon: "◎", breadcrumb: "أهدافي" },
  { label: "الإجازات والمأموريات", icon: "▣" },
  { label: "تقييم الأداء", href: "/evaluations", icon: "☆", breadcrumb: "تقييم الأداء" },
  { label: "تقييماتي", href: "/my-evaluations", icon: "☆", breadcrumb: "تقييماتي" },
  { label: "الإبلاغ", href: "/report", icon: "!", breadcrumb: "الإبلاغ" },
  { label: "سجل التدقيق", href: "/audit", icon: "◉", breadcrumb: "سجل التدقيق" },
  { label: "التقارير", href: "/attendance/report", icon: "▥", breadcrumb: "التقرير الأسبوعي" },
  { label: "متابعة الاجتماعات", href: "/meeting-followup", icon: "☑", breadcrumb: "متابعة الاجتماعات" },
];

const roleNames: Record<string, string> = { admin: "مدير النظام", hr: "مدير الموارد البشرية", branch_manager: "مدير الفرع", accountant: "محاسب", auditor: "مراجع الحسابات", employee: "موظف", yard_supervisor: "مسؤول ساحة" };
type AccessProfile = { role?: string; branch_id?: string | null; user_roles?: string[] | null; additional_permissions?: string[] | null };

export default async function EmployeeWorkspace({ children, userName, email, roleLabel, breadcrumb, initialAccessProfile, searchValue = "" }: { children: ReactNode; userName: string; email: string; roleLabel: string; breadcrumb: string; initialAccessProfile?: AccessProfile | null; searchValue?: string }) {
  let accessProfile: AccessProfile | null = initialAccessProfile ?? null;
  let supabaseClient: Awaited<ReturnType<typeof createClient>> | null = null;
  if (!initialAccessProfile) {
    supabaseClient = await createClient();
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (user) {
      const extendedProfile = await supabaseClient.from("profiles").select("role,user_roles,additional_permissions,branch_id").eq("id", user.id).maybeSingle();
      if (extendedProfile.data) accessProfile = extendedProfile.data as unknown as AccessProfile;
      else if (extendedProfile.error && /user_roles|additional_permissions/i.test(extendedProfile.error.message)) {
        const legacyProfile = await supabaseClient.from("profiles").select("role,branch_id").eq("id", user.id).maybeSingle();
        accessProfile = legacyProfile.data as unknown as AccessProfile;
      }
    }
  }
  let isHeadOfficeMisrata = false;
  if (accessProfile?.branch_id) {
    supabaseClient ??= await createClient();
    const { data } = await supabaseClient.rpc("is_meeting_followup_user");
    isHeadOfficeMisrata = data === true;
  }
  const roles = [...new Set([roleLabel, accessProfile?.role, ...((accessProfile?.user_roles as string[] | null) ?? [])].filter((role): role is string => Boolean(role)))];
  const permissions = (accessProfile?.additional_permissions as string[] | null) ?? [];
  const hasRole = (...values: string[]) => values.some((value) => roles.includes(value));
  const hasPermission = (...values: string[]) => values.some((value) => permissions.includes(value));
  const reportAccess = await qararahReportReader();
  const isBasicEmployee = hasRole("employee") && !hasRole("admin", "hr", "branch_manager", "accountant", "auditor", "yard_supervisor");
  const canSee = (href: string) => {
    if (href === "/whatsapp-reports" || href === "/qararah365/sync") return !!reportAccess?.canManage;
    if (href === catalogAdminUrl) return true;
    if (href === "/qararah365/stock") return !!reportAccess || hasPermission("qararah365.stock");
    if (href.startsWith("/qararah365")) return !!reportAccess;
    if (href === "/") return true;
    if (href === "/employees") return hasRole("admin", "hr", "branch_manager", "auditor") || hasPermission("employees.view_all", "employees.edit", "employees.manage_accounts");
    if (href === "/attendance/import") return hasRole("admin", "hr") || hasPermission("attendance.import");
    if (href === "/attendance") return hasRole("admin", "hr", "branch_manager", "accountant", "auditor", "yard_supervisor") || hasPermission("attendance.view_all", "attendance.manage", "attendance.import");
    if (href === "/my-attendance") return true;
    if (href === "/effects") return true;
    if (href === "/collections") return hasRole("admin", "hr", "branch_manager", "accountant") || hasPermission("collections.view", "collections.manage");
    if (href === "/payroll") return hasRole("admin", "hr", "branch_manager");
    if (href === "/goals") return true;
    if (href === "/evaluations") return hasRole("admin", "hr", "branch_manager", "accountant", "auditor") || hasPermission("evaluations.view_all", "evaluations.evaluate", "evaluations.assign");
    if (href === "/my-evaluations" || href === "/report") return true;
    if (href === "/attendance/report") return hasRole("admin", "hr", "auditor", "branch_manager") || hasPermission("reports.view_all", "reports.export");
    if (href === "/audit") return hasRole("admin", "hr") || hasPermission("audit.view");
    if (href === "/meeting-followup") return isHeadOfficeMisrata;
    return false;
  };
  const compact = usesManagerMenu(email);
  const roleDisplay = compact ? "المدير" : [...new Set([...(accessProfile?.user_roles as string[] | null ?? []), accessProfile?.role].filter((role): role is string => Boolean(role)))].map((role) => roleNames[role] ?? role).join(" · ") || roleLabel;
  const visibleNavigation = workspaceMenu(navigation.filter((item): item is typeof item & { href: string } => typeof item.href === "string" && canSee(item.href)), compact);
  const mobileItems = visibleNavigation;
  return <main className={`app-shell employee-shell${isBasicEmployee ? " mobile-employee-shell" : ""}`} dir="rtl">
    <aside className="sidebar employee-sidebar">
      <div>
        <div className="brand employee-brand"><div className="brand-mark brand-logo-mark"><Image src="/qararah-mark.jpeg" alt="شعار قرارة" width={78} height={78} /></div><div><strong>قرارة</strong><span>نظام الموارد البشرية</span></div></div>
        <p className="menu-caption">القائمة الرئيسية</p>
        <EmployeeSidebarNavigation items={visibleNavigation} breadcrumb={breadcrumb} />
      </div>
      <div className="employee-sidebar-footer"><div className="employee-sidebar-user"><span className="employee-sidebar-avatar">{userName.trim().charAt(0) || "م"}</span><div><strong>{userName}</strong><small>{roleDisplay}</small></div></div><div className="employee-sidebar-status"><i />نظام الموارد البشرية</div><LogoutButton /></div>
    </aside>
    <section className="workspace employee-workspace">
      <header className="topbar"><div className="breadcrumb"><Link href="/">نظام الموارد البشرية</Link><span>/</span>{breadcrumb}</div>{(!compact || breadcrumb === "الرئيسية" || breadcrumb === "الموظفون") && canSee("/employees") && <EmployeeQuickSearch initialValue={searchValue} />}<div className="mobile-account-actions"><LogoutButton /></div><div className="profile"><div className="avatar">{userName.trim().charAt(0) || "م"}</div><div><strong>{userName}</strong><span>{roleDisplay} · {email}</span></div></div></header>
      {children}
    </section>
    <MobileWorkspaceNavigation compact={compact} items={mobileItems} roleLabel={roleLabel} breadcrumb={breadcrumb} />
  </main>;
}
