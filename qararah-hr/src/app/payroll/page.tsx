import { redirect } from "next/navigation";
import { connection } from "next/server";
import EmployeeWorkspace from "@/components/EmployeeWorkspace";
import { loadAccessProfile } from "@/lib/supabase/profile";
import { createClient } from "@/lib/supabase/server";
import PayrollWorkspace, { type AttendanceRecord, type AttendanceReview, type PayrollAuditEntry, type PayrollItem, type PayrollRequest, type RequestEvent } from "./PayrollWorkspace";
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
  let requests: PayrollRequest[] = [];
  let auditEntries: PayrollAuditEntry[] = [];
  let attendanceRecords: AttendanceRecord[] = [];
  let requestEvents: RequestEvent[] = [];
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
      const baseItems = (itemData ?? []) as unknown as Omit<PayrollItem, "attendance_required" | "attendance_review">[];
      const employeeIds = baseItems.map((item) => item.employee_id);
      const start = `${month}-01`;
      const [yearNumber, monthNumber] = month.split("-").map(Number);
      const endExclusive = `${monthNumber === 12 ? yearNumber + 1 : yearNumber}-${String(monthNumber === 12 ? 1 : monthNumber + 1).padStart(2, "0")}-01`;
      const [{ data: attendanceSettings, error: settingsError }, { data: requestData, error: requestError }] = await Promise.all([
        employeeIds.length ? supabase.from("employees").select("id,attendance_required").in("id", employeeIds) : Promise.resolve({ data: [], error: null }),
        supabase.from("hr_events").select("id,employee_id,event_type,status,effective_date,end_date,reason,decision_reason,details,amount,amount_unit,decision_at,approved_at")
          .eq("branch_id", selectedBranchId).in("event_type", ["leave", "permission", "late_permission", "mission", "deduction"])
          .lt("effective_date", endExclusive).or(`effective_date.gte.${start},end_date.gte.${start}`).order("effective_date", { ascending: true }).range(0, 999),
      ]);
      if (settingsError) throw settingsError;
      if (requestError) throw requestError;
      const requiredByEmployee = new Map((attendanceSettings ?? []).map((row) => [row.id as string, row.attendance_required as boolean]));
      const attendanceRows: { employee_id: string; attendance_date: string; status: string; first_in: string | null; last_out: string | null }[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from("attendance_records").select("employee_id,attendance_date,status,first_in,last_out")
          .eq("branch_id", selectedBranchId).gte("attendance_date", start).lt("attendance_date", endExclusive)
          .order("attendance_date", { ascending: true }).range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as typeof attendanceRows;
        attendanceRows.push(...page);
        if (page.length < 1000) break;
      }
      const attendanceByEmployee = new Map<string, AttendanceReview>();
      for (const row of attendanceRows) {
        const current = attendanceByEmployee.get(row.employee_id) ?? { total: 0, late: 0, absent: 0, incomplete: 0, needsReview: 0, missingPunch: 0 };
        current.total += 1;
        if (row.status === "late") current.late += 1;
        if (row.status === "absent") current.absent += 1;
        if (row.status === "incomplete") current.incomplete += 1;
        if (row.status === "needs_review") current.needsReview += 1;
        if (["present", "late", "on_mission"].includes(row.status) && (!row.first_in || !row.last_out)) current.missingPunch += 1;
        attendanceByEmployee.set(row.employee_id, current);
      }
      items = baseItems.map((item) => ({
        ...item,
        attendance_required: requiredByEmployee.get(item.employee_id) ?? true,
        attendance_review: attendanceByEmployee.get(item.employee_id) ?? { total: 0, late: 0, absent: 0, incomplete: 0, needsReview: 0, missingPunch: 0 },
      }));
      requests = (requestData ?? []) as unknown as PayrollRequest[];
      requestEvents = (requestData ?? []) as unknown as RequestEvent[];
      attendanceRecords = attendanceRows.map(({ employee_id, attendance_date, status, first_in }) => ({ employee_id, attendance_date, status, first_in }));
      const auditIds = [String(run.id), ...baseItems.map((item) => item.id), ...baseItems.flatMap((item) => item.payroll_lines.map((line) => line.id))];
      for (let offset = 0; offset < auditIds.length; offset += 75) {
        const { data: auditData, error: auditError } = await supabase.from("audit_log")
          .select("id,entity_table,entity_id,employee_id,action,changed_fields,old_data,new_data,created_at,actor:profiles!audit_log_actor_id_fkey(full_name),employee:employees!audit_log_employee_id_fkey(full_name,first_name,last_name,employee_number)")
          .eq("branch_id", selectedBranchId).in("entity_id", auditIds.slice(offset, offset + 75)).order("created_at", { ascending: false }).limit(100);
        if (auditError) throw auditError;
        auditEntries.push(...((auditData ?? []) as unknown as PayrollAuditEntry[]));
      }
      auditEntries.sort((a, b) => b.created_at.localeCompare(a.created_at));
      auditEntries = auditEntries.slice(0, 100);
    }
  }
  const branchName = branches.find((branch) => branch.id === selectedBranchId)?.name ?? "";
  const roleLabel = roles.includes("admin") ? "مدير النظام" : roles.includes("hr") ? "مدير الموارد البشرية" : "مدير الفرع";

  return <EmployeeWorkspace userName={profile.full_name || user.email || "مستخدم النظام"} email={user.email ?? ""} roleLabel={roleLabel} breadcrumb="الرواتب" initialAccessProfile={profile}>
    <main className="payroll-page page-content" dir="rtl">
      <PayrollWorkspace month={month} branchId={selectedBranchId ?? ""} branchName={branchName} branches={canManageAll ? branches : []} run={run as never} items={items} requests={requests} auditEntries={auditEntries} attendanceRecords={attendanceRecords} requestEvents={requestEvents} canManage={Boolean(selectedBranchId)} />
    </main>
  </EmployeeWorkspace>;
}
