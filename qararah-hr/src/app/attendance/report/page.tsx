import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";
import WeeklyAttendanceReport from "./WeeklyAttendanceReport";

export const instant = false;

const normalizeBranch = (value: string) => value.trim().toLocaleLowerCase("ar").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/^شركة\s+قرارة\s+/, "").replace(/^فرع\s+/, "").replace(/[&\s-]/g, "");
const REPORT_BRANCH_ALIASES: Record<string, string[]> = {
  "التعمير": ["التعمير"], "إنباك-": ["النباك", "انبك", "إنباك"], GR: ["gr"],
  "الرئيسى": ["الرئيسي", "الرئيسى", "الإدارة الرئيسية مصراتة"],
  "فرع السبعةVIP": ["vip", "السبعة", "السبعة & vip", "مصنع قص vip"],
  "وادى الربيع": ["وادي الربيع", "وادى الربيع"], "عين زارة": ["عين زارة"],
};

export default async function AttendanceReportPage() {
  await connection();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await loadAccessProfile<{ full_name: string | null; role: string; branch_id?: string | null; user_roles?: string[] | null; additional_permissions?: string[] | null }>(supabase, user.id, "full_name,role,branch_id,user_roles,additional_permissions", "full_name,role,branch_id");
  if (!profile) redirect("/setup-required");
  const roles = [...new Set([profile.role, ...((profile.user_roles as string[] | null) ?? [])])];
  const permissions = (profile.additional_permissions as string[] | null) ?? [];
  const isHR = roles.some((role) => ["admin", "hr"].includes(role));
  const isAuditor = roles.includes("auditor");
  const isBranchManager = roles.includes("branch_manager");
  const canViewReport = isHR || isAuditor || isBranchManager || permissions.includes("reports.view_all") || permissions.includes("reports.export");
  if (!canViewReport) redirect("/attendance");
  const canExportReport = isHR || isAuditor || isBranchManager || permissions.includes("reports.export");
  const roleLabel = roles.includes("admin") ? "مدير النظام" : roles.includes("hr") ? "مدير الموارد البشرية" : isBranchManager ? "مدير الفرع" : roles.includes("auditor") ? "مراجع حسابات" : "مصرح بالتقارير";
  const branchQuery = supabase.from("branches").select("id,name").order("name");
  const { data: branchRows } = isBranchManager && profile.branch_id ? await branchQuery.eq("id", profile.branch_id) : await branchQuery;
  const branchIds = Object.fromEntries(Object.entries(REPORT_BRANCH_ALIASES).flatMap(([sheet, aliases]) => {
    const match = (branchRows ?? []).find((item) => aliases.some((alias) => normalizeBranch(alias) === normalizeBranch(item.name)));
    return match ? [[sheet, match.id]] : [];
  }));
  const branchIdList = Object.values(branchIds);
  const { data: savedScheduleRows, error: scheduleError } = branchIdList.length
    ? await supabase.from("branch_work_schedules").select("branch_id,weekday,start_time,end_time").in("branch_id", branchIdList)
    : { data: [], error: null };
  const branch = (branchRows ?? []).find((item) => item.id === profile.branch_id) ?? null;
  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="التقرير الأسبوعي" initialAccessProfile={profile}>
    <main className="attendance-page page-content" dir="rtl">
      <section className="attendance-welcome"><div><p className="eyebrow">تقارير الحضور والانصراف</p><h1>التقرير الأسبوعي</h1><p className="welcome-copy">{isBranchManager ? "جهّز تقرير الحضور لموظفي فرعك فقط." : "جهّز تقرير الإدارة حسب الفترة والدوام المعتمد لكل فرع."}</p></div><Link className="secondary-button" href="/attendance">العودة للحضور</Link></section>
      <WeeklyAttendanceReport canExport={canExportReport} branchName={isBranchManager ? branch?.name ?? null : null} canEditSchedule={isHR} branchIds={branchIds} savedScheduleRows={(savedScheduleRows ?? []) as { branch_id: string; weekday: number; start_time: string | null; end_time: string | null }[]} schedulesAvailable={!scheduleError} />
    </main>
  </EmployeeWorkspace>;
}
