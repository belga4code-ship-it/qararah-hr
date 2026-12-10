import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { loadAccessProfile } from "@/lib/supabase/profile";
import { createClient } from "@/lib/supabase/server";
import PayrollWorkspace, { type PayrollItem } from "./PayrollWorkspace";
import "./payroll.css";

export const instant = false;

const tripoliMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit" }).format(new Date());

export default async function PayrollPage({ searchParams }: { searchParams: Promise<{ month?: string; branch?: string }> }) {
  await connection();
  const params = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? "") ? params.month! : tripoliMonth();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await loadAccessProfile<{ full_name: string | null; role: string; branch_id: string | null; user_roles?: string[] | null; additional_permissions?: string[] | null }>(supabase, user.id, "full_name,role,branch_id,user_roles,additional_permissions", "full_name,role,branch_id");
  if (!profile) redirect("/setup-required");
  const roles = [...new Set([profile.role, ...((profile.user_roles as string[] | null) ?? [])])];
  const canManageAll = roles.some((role) => role === "admin" || role === "hr");
  const isBranchManager = roles.includes("branch_manager");
  if (!canManageAll && !isBranchManager) redirect("/");
  if (isBranchManager && !canManageAll && !profile.branch_id) redirect("/");

  const { data: branchesData } = canManageAll
    ? await supabase.from("branches").select("id,name").eq("is_active", true).order("name")
    : profile.branch_id
      ? await supabase.from("branches").select("id,name").eq("id", profile.branch_id).limit(1)
      : { data: [] };
  const branches = (branchesData ?? []) as { id: string; name: string }[];
  const selectedBranchId = (canManageAll && branches.some((branch) => branch.id === params.branch) ? params.branch : null)
    ?? (isBranchManager && !canManageAll ? profile.branch_id : branches[0]?.id ?? null);
  let run: Record<string, unknown> | null = null;
  let items: PayrollItem[] = [];
  let attendanceRecords: { employee_id: string; attendance_date: string; first_in: string | null; status: string }[] = [];
  let requestEvents: { id: string; employee_id: string; event_type: string; effective_date: string; end_date: string | null; status: string; reason: string | null; details: Record<string, unknown> | null }[] = [];
  if (selectedBranchId) {
    const { data: runData, error: runError } = await supabase.from("payroll_runs")
      .select("id,period_month,branch_id,status,created_by,created_at,approved_by,approved_at")
      .eq("period_month", `${month}-01`).eq("branch_id", selectedBranchId).maybeSingle();
    if (runError) throw runError;
    run = runData as Record<string, unknown> | null;
    if (run) {
      const { data: itemData, error: itemError } = await supabase.from("payroll_items")
        .select("id,employee_id,employee_number,employee_name,salary_amount,payroll_lines(id,line_type,description,amount,source_event_id,created_at)")
        .eq("payroll_run_id", String(run.id)).order("employee_name");
      if (itemError) throw itemError;
      items = (itemData ?? []) as unknown as PayrollItem[];
      const employeeIds = items.map((item) => item.employee_id);
      if (employeeIds.length) {
        const [{ data: employeeData, error: employeeError }, { data: attendanceData, error: attendanceError }, { data: eventData, error: eventError }] = await Promise.all([
          supabase.from("employees").select("id,attendance_required").in("id", employeeIds),
          supabase.from("attendance_records").select("employee_id,attendance_date,first_in,status").eq("branch_id", selectedBranchId).gte("attendance_date", `${month}-01`).lte("attendance_date", `${month}-${new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate().toString().padStart(2, "0")}`).in("employee_id", employeeIds),
          supabase.from("hr_events").select("id,employee_id,event_type,effective_date,end_date,status,reason,details").eq("branch_id", selectedBranchId).in("event_type", ["leave", "late_permission", "permission", "mission"]).lte("effective_date", `${month}-${new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate().toString().padStart(2, "0")}`).or(`effective_date.gte.${month}-01,end_date.gte.${month}-01`),
        ]);
        if (employeeError) throw employeeError;
        if (attendanceError) throw attendanceError;
        if (eventError) throw eventError;
        const attendanceRequired = new Map((employeeData ?? []).map((employee) => [employee.id, employee.attendance_required !== false]));
        items = items.map((item) => ({ ...item, attendance_required: attendanceRequired.get(item.employee_id) ?? true }));
        attendanceRecords = (attendanceData ?? []) as typeof attendanceRecords;
        requestEvents = (eventData ?? []) as typeof requestEvents;
      }
    }
  }
  const branchName = branches.find((branch) => branch.id === selectedBranchId)?.name ?? "";
  const roleLabel = roles.includes("admin") ? "مدير النظام" : roles.includes("hr") ? "مدير الموارد البشرية" : "مدير الفرع";

  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="الرواتب" initialAccessProfile={profile}>
    <main className="payroll-page page-content" dir="rtl">
      <PayrollWorkspace month={month} branchId={selectedBranchId ?? ""} branchName={branchName} branches={canManageAll ? branches : []} run={run as never} items={items} attendanceRecords={attendanceRecords} requestEvents={requestEvents} canManage={Boolean(selectedBranchId)} />
    </main>
  </EmployeeWorkspace>;
}
