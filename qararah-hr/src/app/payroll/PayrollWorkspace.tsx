"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import ExcelJS from "exceljs";
import { createClient } from "@/lib/supabase/client";
import { toWesternDigits } from "@/lib/digits";

type Line = { id: string; line_type: "allowance" | "deduction"; description: string; amount: number; source_event_id: string | null; created_at: string };
export type AttendanceReview = { total: number; late: number; absent: number; incomplete: number; needsReview: number; missingPunch: number };
export type PayrollItem = { id: string; employee_id: string; employee_number: string; employee_name: string; salary_amount: number | null; attendance_required?: boolean; attendance_review?: AttendanceReview; payroll_lines: Line[] };
type Run = { id: string; period_month: string; branch_id: string; status: "draft" | "approved"; created_by: string; created_at: string; approved_by: string | null; approved_at: string | null };
type Branch = { id: string; name: string };
type LineDraft = { type: "allowance" | "deduction"; description: string; amount: string };
export type AttendanceRecord = { employee_id: string; attendance_date: string; first_in: string | null; status: string };
export type RequestEvent = { id: string; employee_id: string; event_type: string; effective_date: string; end_date: string | null; status: string; reason: string | null; decision_reason?: string | null; details?: Record<string, unknown> | null; amount?: number | null; amount_unit?: string | null; decision_at?: string | null; approved_at?: string | null };
export type PayrollAuditEntry = { id: string; entity_table: string; entity_id: string; employee_id: string | null; action: "INSERT" | "UPDATE" | "DELETE"; changed_fields: string[]; old_data: Record<string, unknown> | null; new_data: Record<string, unknown> | null; created_at: string; actor: { full_name: string } | null; employee: { full_name: string | null; first_name: string | null; last_name: string | null; employee_number: string } | null };
type LateEntry = { date: string; firstIn: string; minutes: number };
type ExcusedEntry = { date: string; labels: string[] };
type ReviewEntry = { date: string; firstIn: string; reason: string };
type PartialPermissionEntry = { date: string; expectedTime: string; firstIn: string; minutesExcused: number };
type AttendanceEstimate = { lateMinutes: number; deductionDays: number; amount: number | null; lateEntries: LateEntry[]; excusedEntries: ExcusedEntry[]; permissionEntries: PartialPermissionEntry[]; approvedOtherEntries: ExcusedEntry[]; reviewEntries: ReviewEntry[]; pendingRequests: number; attendanceRecordCount: number };

const currency = (value: number) => value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (value: string) => {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("ar-LY", { month: "long", year: "numeric", timeZone: "Africa/Tripoli" }).format(new Date(Date.UTC(year, month - 1, 15)));
};
const rowTotals = (item: PayrollItem) => {
  const additions = item.payroll_lines.filter((line) => line.line_type === "allowance").reduce((sum, line) => sum + Number(line.amount), 0);
  const deductions = item.payroll_lines.filter((line) => line.line_type === "deduction").reduce((sum, line) => sum + Number(line.amount), 0);
  return { additions, deductions, net: Number(item.salary_amount ?? 0) + additions - deductions };
};

const estimateLinePrefix = (month: string) => `خصم تأخير تقديري (${month})`;
const findAttendanceEstimateLine = (item: PayrollItem, month: string) => item.payroll_lines.find((line) => line.line_type === "deduction" && line.description.startsWith(estimateLinePrefix(month)));
const savedEstimateDays = (line: Line | undefined) => {
  const match = line?.description.match(/·\s*([\d.]+)\s*يوم/);
  return match ? Number(match[1]) : null;
};
const eventLabels: Record<string, string> = { leave: "إجازة معتمدة", late_permission: "إذن تأخير معتمد", permission: "إذن معتمد", mission: "مأمورية معتمدة" };
const durationLabel = (minutes: number) => `${Math.floor(minutes / 60)} ساعة و${minutes % 60} دقيقة`;

function deductionDaysForLate(minutes: number) {
  if (minutes <= 15) return 0;
  if (minutes < 60) return 0.25;
  if (minutes < 120) return 0.5;
  if (minutes < 360) return 1;
  if (minutes < 480) return 2;
  if (minutes <= 600) return 3;
  return 5;
}

function estimateAttendanceDeduction(item: PayrollItem, records: AttendanceRecord[], events: RequestEvent[], month: string): AttendanceEstimate {
  const start = `${month}-01`;
  const end = `${month}-${new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate().toString().padStart(2, "0")}`;
  const employeeEvents = events.filter((event) => event.employee_id === item.employee_id && event.effective_date <= end && (event.end_date ?? event.effective_date) >= start);
  const approved = employeeEvents.filter((event) => event.status === "approved");
  const pendingRequests = employeeEvents.filter((event) => event.status === "pending").length;
  const lateEntries: LateEntry[] = [];
  const excusedMap = new Map<string, string[]>();
  const approvedOtherMap = new Map<string, string[]>();
  const reviewEntries: ReviewEntry[] = [];
  const permissionEntries: PartialPermissionEntry[] = [];
  const employeeRecords = records.filter((entry) => entry.employee_id === item.employee_id && entry.attendance_date >= start && entry.attendance_date <= end);
  if (item.attendance_required === false) return { lateMinutes: 0, deductionDays: 0, amount: 0, lateEntries, excusedEntries: [], permissionEntries, approvedOtherEntries: [], reviewEntries, pendingRequests, attendanceRecordCount: employeeRecords.length };
  for (const record of employeeRecords) {
    const [year, monthNumber, day] = record.attendance_date.split("-").map(Number);
    if (new Date(Date.UTC(year, monthNumber - 1, day)).getUTCDay() === 5) continue;
    const fullDayExcuses = approved.filter((event) => ["leave", "mission"].includes(event.event_type) && event.effective_date <= record.attendance_date && (event.end_date ?? event.effective_date) >= record.attendance_date);
    if (fullDayExcuses.length) {
      excusedMap.set(record.attendance_date, [...new Set(fullDayExcuses.map((event) => eventLabels[event.event_type] ?? "إجراء معتمد"))]);
      continue;
    }
    const approvedExitPermissions = approved.filter((event) => event.event_type === "permission" && event.effective_date <= record.attendance_date && (event.end_date ?? event.effective_date) >= record.attendance_date);
    if (approvedExitPermissions.length) approvedOtherMap.set(record.attendance_date, ["إذن خروج معتمد؛ لا يغيّر حساب تأخير الدخول"]);
    const firstIn = record.first_in;
    if (!firstIn) {
      reviewEntries.push({ date: record.attendance_date, firstIn: "", reason: "سجل اليوم لا يحتوي على بصمة دخول؛ راجعه قبل اعتماد الراتب" });
      continue;
    }
    const [hour, minute] = firstIn.split(":").map(Number);
    if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      reviewEntries.push({ date: record.attendance_date, firstIn, reason: "صيغة وقت الدخول غير واضحة" });
      continue;
    }
    const clockMinutes = hour * 60 + minute;
    if (clockMinutes >= 12 * 60) {
      reviewEntries.push({ date: record.attendance_date, firstIn, reason: "وقت الدخول بعد الظهر؛ راجعه قبل احتساب أي خصم" });
      continue;
    }
    const latePermissions = approved.filter((event) => event.event_type === "late_permission" && event.effective_date <= record.attendance_date && (event.end_date ?? event.effective_date) >= record.attendance_date);
    const permittedTimes = latePermissions.map((event) => typeof event.details?.requested_time === "string" ? event.details.requested_time : null).filter((value): value is string => Boolean(value && /^\d{2}:\d{2}$/.test(value) && Number(value.slice(0, 2)) <= 23 && Number(value.slice(3, 5)) <= 59));
    if (latePermissions.length && !permittedTimes.length) {
      reviewEntries.push({ date: record.attendance_date, firstIn, reason: "يوجد إذن تأخير معتمد لكن وقته غير مسجل؛ راجع الطلب قبل احتساب الخصم" });
      continue;
    }
    const expectedTime = permittedTimes.sort().slice(-1)[0];
    const allowedArrival = expectedTime ? Math.max(9 * 60 + 15, Number(expectedTime.slice(0, 2)) * 60 + Number(expectedTime.slice(3, 5))) : 9 * 60 + 15;
    const rawLateMinutes = Math.max(0, clockMinutes - (9 * 60 + 15));
    const lateMinutes = Math.max(0, clockMinutes - allowedArrival);
    if (expectedTime && rawLateMinutes > lateMinutes) permissionEntries.push({ date: record.attendance_date, expectedTime, firstIn, minutesExcused: rawLateMinutes - lateMinutes });
    if (lateMinutes > 0) lateEntries.push({ date: record.attendance_date, firstIn, minutes: lateMinutes });
  }
  const lateMinutes = lateEntries.reduce((sum, entry) => sum + entry.minutes, 0);
  const deductionDays = deductionDaysForLate(lateMinutes);
  const amount = item.salary_amount == null || !employeeRecords.length || reviewEntries.length || pendingRequests ? null : Math.round((Number(item.salary_amount) / 30 * deductionDays) * 100) / 100;
  return { lateMinutes, deductionDays, amount, lateEntries, excusedEntries: [...excusedMap].map(([date, labels]) => ({ date, labels })), permissionEntries, approvedOtherEntries: [...approvedOtherMap].map(([date, labels]) => ({ date, labels })), reviewEntries, pendingRequests, attendanceRecordCount: employeeRecords.length };
}

export default function PayrollWorkspace({ month, branchId, branchName, branches, run, items, requests, auditEntries, attendanceRecords, requestEvents, canManage }: { month: string; branchId: string; branchName: string; branches: Branch[]; run: Run | null; items: PayrollItem[]; requests: RequestEvent[]; auditEntries: PayrollAuditEntry[]; attendanceRecords: AttendanceRecord[]; requestEvents: RequestEvent[]; canManage: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [lineDrafts, setLineDrafts] = useState<Record<string, LineDraft>>({});
  const [busyEmployee, setBusyEmployee] = useState<string | null>(null);
  const totals = useMemo(() => items.reduce((sum, item) => { const row = rowTotals(item); sum.salary += Number(item.salary_amount ?? 0); sum.additions += row.additions; sum.deductions += row.deductions; sum.net += row.net; return sum; }, { salary: 0, additions: 0, deductions: 0, net: 0 }), [items]);
  const attendanceEstimates = useMemo(() => new Map(items.map((item) => [item.employee_id, estimateAttendanceDeduction(item, attendanceRecords, requestEvents, month)])), [items, attendanceRecords, requestEvents, month]);
  const unaddedAttendanceItems = items.filter((item) => !findAttendanceEstimateLine(item, month));
  const estimatedTotal = useMemo(() => unaddedAttendanceItems.reduce((sum, item) => sum + (attendanceEstimates.get(item.employee_id)?.amount ?? 0), 0), [unaddedAttendanceItems, attendanceEstimates]);
  const estimatedDaysTotal = useMemo(() => unaddedAttendanceItems.reduce((sum, item) => { const estimate = attendanceEstimates.get(item.employee_id); return sum + (estimate?.amount == null ? 0 : estimate.deductionDays); }, 0), [unaddedAttendanceItems, attendanceEstimates]);
  const missingSalary = items.filter((item) => item.salary_amount == null).length;
  const attendanceNeedsReview = items.filter((item) => {
    const estimate = attendanceEstimates.get(item.employee_id)!;
    return estimate.pendingRequests > 0 || (item.attendance_required !== false && (estimate.attendanceRecordCount === 0 || estimate.reviewEntries.length > 0));
  }).length;
  const pendingRequestCount = [...attendanceEstimates.values()].reduce((sum, estimate) => sum + estimate.pendingRequests, 0);
  const unknownEstimates = unaddedAttendanceItems.filter((item) => attendanceEstimates.get(item.employee_id)?.amount == null).length;
  const negativeNetItems = items.filter((item) => rowTotals(item).net < 0).length;
  const payrollReady = missingSalary === 0 && attendanceNeedsReview === 0 && negativeNetItems === 0;
  const pendingFinancialRequests = requests.filter((request) => request.status === "pending" && ["leave", "deduction"].includes(request.event_type)).length;
  const attendanceAlerts = items.filter((item) => {
    const review = item.attendance_review;
    return item.attendance_required !== false && (!review || review.total === 0 || review.late > 0 || review.absent > 0 || review.incomplete > 0 || review.needsReview > 0 || review.missingPunch > 0);
  }).length;
  const approved = run?.status === "approved";

  function navigate(nextMonth: string, nextBranch = branchId) {
    const query = new URLSearchParams({ month: nextMonth });
    if (nextBranch) query.set("branch", nextBranch);
    router.push(`/payroll?${query.toString()}`);
  }

  async function createDraft() {
    if (!branchId || busy) return;
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { data, error } = await supabase.rpc("create_payroll_draft", { p_period_month: `${month}-01`, p_branch_id: branchId });
      if (error) throw error;
      setMessage("تم تجهيز مسودة الراتب من الرواتب المسجلة والخصومات المعتمدة. راجعها قبل الاعتماد.");
      router.refresh();
      if (typeof data === "string") setExpanded(null);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر تجهيز مسودة الرواتب.");
    } finally { setBusy(false); }
  }

  async function addLine(item: PayrollItem) {
    const draft = lineDrafts[item.id] ?? { type: "allowance", description: "", amount: "" };
    const amount = Number(draft.amount);
    if (!draft.description.trim() || !Number.isFinite(amount) || amount <= 0) { setMessage("أدخل وصفًا واضحًا ومبلغًا أكبر من صفر."); return; }
    setBusyEmployee(item.id); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("add_payroll_line", { p_payroll_run_id: run?.id, p_employee_id: item.employee_id, p_line_type: draft.type, p_description: draft.description.trim(), p_amount: amount });
      if (error) throw error;
      setLineDrafts((current) => ({ ...current, [item.id]: { type: "allowance", description: "", amount: "" } }));
      setMessage("تمت إضافة البند للمسودة وتسجيله في سجل التدقيق.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر إضافة البند.");
    } finally { setBusyEmployee(null); }
  }

  async function addAttendanceEstimate(item: PayrollItem, estimate: AttendanceEstimate) {
    if (!run || approved || estimate.amount == null || estimate.amount <= 0 || busyEmployee) return;
    const description = `${estimateLinePrefix(month)} · ${durationLabel(estimate.lateMinutes)} · ${estimate.deductionDays} يوم`;
    setBusyEmployee(item.id); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("add_payroll_line", { p_payroll_run_id: run.id, p_employee_id: item.employee_id, p_line_type: "deduction", p_description: description, p_amount: estimate.amount });
      if (error) throw error;
      setMessage(`تمت إضافة خصم التأخير التقديري لموظف ${item.employee_name} إلى المسودة، ويمكن مراجعته أو حذفه قبل الاعتماد.`);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر إضافة الخصم التقديري للمسودة.");
    } finally { setBusyEmployee(null); }
  }

  async function removeLine(line: Line, employeeId: string) {
    if (line.source_event_id) return;
    const reason = window.prompt("اكتب سبب حذف هذا البند. سيظهر السبب في سجل التدقيق:");
    if (!reason?.trim() || reason.trim().length < 3) { setMessage("أُلغي الحذف: يلزم كتابة سبب واضح لا يقل عن 3 أحرف."); return; }
    setBusyEmployee(employeeId); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("remove_payroll_line_with_reason", { p_payroll_line_id: line.id, p_reason: reason.trim() });
      if (error) throw error;
      setMessage("تم حذف البند اليدوي من المسودة وتسجيل ذلك في سجل التدقيق.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر حذف البند اليدوي.");
    } finally { setBusyEmployee(null); }
  }

  async function approve() {
    if (!run || busy || !payrollReady) return;
    if (!window.confirm("تأكيد اعتماد كشف الرواتب بعد مراجعة الحضور والخصومات والتأكد يدويًا من اكتمال استيراد بيانات الشهر؟ سيُقفل التعديل على هذه المسودة، ولا ينفذ النظام أي تحويل مالي.")) return;
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { error } = await supabase.rpc("approve_payroll_run", { p_payroll_run_id: run.id });
      if (error) throw error;
      setMessage("تم اعتماد كشف الرواتب وتسجيل المسؤول وتاريخ الاعتماد.");
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "تعذر اعتماد كشف الرواتب.");
    } finally { setBusy(false); }
  }

  async function exportExcel() {
    if (!items.length) return;
    setBusy(true); setMessage("");
    try {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = "نظام الموارد البشرية - قرارة";
      const sheet = workbook.addWorksheet("كشف الرواتب", { views: [{ rightToLeft: true, state: "frozen", ySplit: 4 }] });
      sheet.columns = [
        { header: "الكود الوظيفي", key: "number", width: 20 }, { header: "اسم الموظف", key: "name", width: 32 },
        { header: "الراتب الأساسي (د.ل)", key: "salary", width: 22 }, { header: "الإضافات (د.ل)", key: "additions", width: 18 },
        { header: "الخصومات المسجلة (د.ل)", key: "deductions", width: 22 }, { header: "خصم التأخير التقديري (د.ل)", key: "estimated", width: 26 },
        { header: "أيام الخصم المقترحة", key: "days", width: 20 }, { header: "دقائق التأخير بعد السماح", key: "late", width: 24 },
        { header: "الصافي بعد الخصومات المسجلة (د.ل)", key: "net", width: 30 }, { header: "تفاصيل البنود", key: "details", width: 60 }, { header: "حالة الحضور والمراجعة", key: "attendance", width: 58 },
      ];
      sheet.mergeCells("A1:K1"); sheet.getCell("A1").value = `كشف رواتب ${monthLabel(month)} · ${branchName}`;
      sheet.mergeCells("A2:K2"); sheet.getCell("A2").value = `الحالة: ${approved ? "معتمد" : "مسودة للمراجعة"} · خصم التأخير تقديري وغير مضاف للصافي إلا بعد إدخاله للمسودة`;
      sheet.getRow(1).font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173B5D" } };
      sheet.getRow(2).font = { italic: true, color: { argb: "FF60758B" } };
      sheet.getRow(3).values = ["الكود الوظيفي", "اسم الموظف", "الراتب الأساسي (د.ل)", "الإضافات (د.ل)", "الخصومات المسجلة (د.ل)", "خصم التأخير التقديري (د.ل)", "أيام الخصم المقترحة", "دقائق التأخير بعد السماح", "الصافي بعد الخصومات المسجلة (د.ل)", "تفاصيل البنود", "حالة الحضور والمراجعة"];
      sheet.getRow(3).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(3).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2A668B" } };
      for (const item of items) {
        const sums = rowTotals(item);
        const estimate = attendanceEstimates.get(item.employee_id)!;
        const savedEstimate = findAttendanceEstimateLine(item, month);
        const lines = item.payroll_lines.map((line) => `${line.line_type === "allowance" ? "إضافة" : "خصم"}: ${line.description} — ${currency(Number(line.amount))} د.ل${line.source_event_id ? " (طلب معتمد)" : ""}`).join("\n");
        const attendanceState = [estimate.attendanceRecordCount ? `${estimate.attendanceRecordCount} سجل حضور` : "لا توجد سجلات حضور", estimate.pendingRequests ? `${estimate.pendingRequests} طلب معلّق` : "", estimate.reviewEntries.length ? `${estimate.reviewEntries.length} حركة تحتاج مراجعة` : "", ...estimate.excusedEntries.flatMap((entry) => entry.labels.map((label) => `${entry.date}: ${label}`)), ...estimate.permissionEntries.map((entry) => `${entry.date}: إذن حتى ${entry.expectedTime}، استُبعد ${entry.minutesExcused} دقيقة`), ...estimate.approvedOtherEntries.flatMap((entry) => entry.labels.map((label) => `${entry.date}: ${label}`)), ...estimate.reviewEntries.map((entry) => `${entry.date}: ${entry.reason}`)].filter(Boolean).join("\n");
        sheet.addRow([toWesternDigits(item.employee_number), toWesternDigits(item.employee_name), item.salary_amount == null ? "غير مسجل" : Number(item.salary_amount), sums.additions, sums.deductions, savedEstimate ? Number(savedEstimate.amount) : estimate.amount, savedEstimate ? (savedEstimateDays(savedEstimate) ?? estimate.deductionDays) : estimate.deductionDays, estimate.lateMinutes, sums.net, lines || "—", attendanceState || "مكتمل للمراجعة"]);
      }
      const exportedAttendanceAmount = items.reduce((sum, item) => { const estimate = attendanceEstimates.get(item.employee_id)!; const saved = findAttendanceEstimateLine(item, month); return sum + (saved ? Number(saved.amount) : (estimate.amount ?? 0)); }, 0);
      const exportedAttendanceDays = items.reduce((sum, item) => { const estimate = attendanceEstimates.get(item.employee_id)!; const saved = findAttendanceEstimateLine(item, month); return sum + (saved ? (savedEstimateDays(saved) ?? estimate.deductionDays) : (estimate.amount == null ? 0 : estimate.deductionDays)); }, 0);
      sheet.addRow(["الإجمالي", "", totals.salary, totals.additions, totals.deductions, exportedAttendanceAmount, exportedAttendanceDays, [...attendanceEstimates.values()].reduce((sum, estimate) => sum + estimate.lateMinutes, 0), totals.net, "", `حالات غير محسومة: ${attendanceNeedsReview} · تقديرات غير مكتملة: ${unknownEstimates}`]);
      sheet.eachRow((row, index) => { row.alignment = { vertical: "middle", horizontal: "right", wrapText: true }; if (index >= 4) row.height = 30; });
      const buffer = await workbook.xlsx.writeBuffer();
      const url = URL.createObjectURL(new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const link = document.createElement("a"); link.href = url; link.download = `كشف-رواتب-${month}-${branchName}.xlsx`; link.click(); URL.revokeObjectURL(url);
      setMessage("تم تصدير كشف الرواتب إلى Excel.");
    } catch { setMessage("تعذر تجهيز ملف Excel."); }
    finally { setBusy(false); }
  }

  return <>
    <section className="payroll-hero"><div><span className="eyebrow">إدارة الرواتب</span><h1>مسيرات الرواتب</h1><p>مسودات شهرية بالدينار الليبي، مع إظهار مصدر كل إضافة أو خصم واعتمادها يدويًا.</p></div><div className="payroll-hero-period"><b>{monthLabel(month)}</b><span>{branchName || "اختر الفرع"}</span></div></section>
    <section className="payroll-toolbar panel"><label>الشهر<input type="month" value={month} onChange={(event) => navigate(event.target.value)} /></label>{branches.length > 0 && <label>الفرع<select value={branchId} onChange={(event) => navigate(month, event.target.value)}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}<div className="payroll-actions">{run && <><button type="button" className="secondary-button" onClick={() => window.print()}>طباعة / PDF</button><button type="button" className="secondary-button" disabled={busy || !items.length} onClick={() => void exportExcel()}>{busy ? "جارٍ التصدير…" : "تصدير Excel"}</button></>}{!approved && canManage && <button type="button" className="primary-button" disabled={busy || !branchId} onClick={() => void createDraft()}>{busy ? "جارٍ تجهيز المسودة…" : run ? "تحديث المسودة" : "إنشاء مسودة الشهر"}</button>}{run && !approved && <button type="button" className="payroll-approve-button" disabled={busy || !payrollReady || pendingFinancialRequests > 0} title={!payrollReady || pendingFinancialRequests ? "عالج حالات الراتب أو الحضور أو الطلبات المالية غير المحسومة أولاً" : undefined} onClick={() => void approve()}>{busy ? "جارٍ الاعتماد…" : "اعتماد كشف الرواتب"}</button>}</div></section>
    {message && <p className="payroll-message" role="status">{message}</p>}
    <div className="payroll-policy-note"><b>شرائح الخصم التقديري</b><span>يبدأ احتساب تأخير الدخول بعد سماح 15 دقيقة من 9:00 صباحًا، ولأيام العمل فقط (الجمعة عطلة): حتى 15 دقيقة بلا خصم؛ أكثر من 15 دقيقة إلى أقل من ساعة = ربع يوم؛ من ساعة إلى أقل من ساعتين = نصف يوم؛ من ساعتين إلى أقل من 6 ساعات = يوم واحد (ومنها 5 ساعات)؛ من 6 إلى أقل من 8 ساعات = يومان؛ من 8 إلى 10 ساعات = 3 أيام؛ وأكثر من 10 ساعات = 5 أيام. الإجازة أو المأمورية المعتمدة تستثني اليوم، وإذن التأخير المعتمد يخصم مدته من التأخير حسب الوقت المتوقع المسجل. إذن الخروج لا يغير حساب الدخول. الطلب المعلّق أو سجل الحضور الناقص/غير المعتاد يوقف التقدير للمراجعة. أيام الغياب لا تُستنتج من غياب البصمة وحده؛ طابق فترة ملف البصمة مع المصدر قبل الاعتماد. المبلغ = الراتب الشهري ÷ 30 × أيام الخصم، ولا يدخل في صافي المسودة إلا عند إضافته إليها.</span></div>
    {run ? <>
      <section className="payroll-summary" aria-label="ملخص الرواتب"><article><span>الرواتب الأساسية المسجلة</span><strong>{currency(totals.salary)} <small>د.ل</small></strong></article><article className="payroll-positive"><span>الإضافات اليدوية</span><strong>{currency(totals.additions)} <small>د.ل</small></strong></article><article className="payroll-negative"><span>الخصومات المسجلة</span><strong>{currency(totals.deductions)} <small>د.ل</small></strong></article><article className="payroll-estimated"><span>خصومات التأخير التقديرية (غير مضافة)</span><strong>{currency(estimatedTotal)} <small>د.ل</small></strong><small>{estimatedDaysTotal} يوم خصم مقترح · {unknownEstimates} موظف غير محسوم تقديره</small></article><article className="payroll-net"><span>صافي المسودة دون التقدير</span><strong>{currency(totals.net)} <small>د.ل</small></strong></article></section>
      <section className="payroll-close-checklist panel" aria-label="قائمة التحقق قبل إقفال الرواتب"><header><div><h2>قائمة التحقق قبل إقفال الرواتب</h2><p>تأكد من اكتمال البنود ومراجعة الحالات قبل اعتماد المسيرة.</p></div><b className={payrollReady ? "ready" : "needs-review"}>{payrollReady ? "جاهز للمراجعة النهائية" : "تحتاج عناصر إلى مراجعة"}</b></header><div className="payroll-close-checks"><span className={missingSalary ? "needs-review" : "ready"}><i>{missingSalary ? "!" : "✓"}</i><b>الرواتب الأساسية</b><small>{missingSalary ? `${missingSalary} موظف دون راتب` : "مسجلة للجميع"}</small></span><span className={attendanceNeedsReview ? "needs-review" : "ready"}><i>{attendanceNeedsReview ? "!" : "✓"}</i><b>سجل الحضور والطلبات</b><small>{attendanceNeedsReview ? `${attendanceNeedsReview} موظف يحتاج مراجعة` : "لا توجد حالات معلقة"}</small></span><span className={pendingRequestCount ? "needs-review" : "ready"}><i>{pendingRequestCount ? "!" : "✓"}</i><b>الطلبات المؤثرة</b><small>{pendingRequestCount ? `${pendingRequestCount} طلب ينتظر القرار` : "كل الطلبات محسومة"}</small></span><span className={negativeNetItems ? "needs-review" : "ready"}><i>{negativeNetItems ? "!" : "✓"}</i><b>صافي الراتب</b><small>{negativeNetItems ? `${negativeNetItems} صافي سالب` : "لا توجد مبالغ سالبة"}</small></span></div><p className="payroll-close-source-note">قائمة التحقق تؤكد وجود البيانات، لكنها لا تثبت وحدها أن ملف البصمة يغطي الشهر كاملًا. طابق فترة الملف مع نظام البصمة قبل الاعتماد.</p></section>
      <section className="payroll-review panel">
        <header className="payroll-ledger-heading"><div><h2>مراجعة الحضور والطلبات قبل الاعتماد</h2><p>السجل الناقص أو الطلب المعلّق يظل ظاهرًا للمراجعة.</p></div><span className={`payroll-review-badge ${attendanceAlerts || pendingFinancialRequests ? "attention" : "clear"}`}>{attendanceAlerts || pendingFinancialRequests ? "تحتاج مراجعة" : "لا توجد تنبيهات"}</span></header>
        <div className="payroll-review-stats"><article><span>موظفون عليهم متابعة حضور</span><strong>{attendanceAlerts}</strong></article><article><span>طلبات مالية معلقة</span><strong>{pendingFinancialRequests}</strong></article><article><span>طلبات معروضة للفترة</span><strong>{requests.length}</strong></article></div>
        {pendingFinancialRequests > 0 && <p className="payroll-warning">لا تعتمد المسودة قبل حسم طلبات الإجازة أو الخصم المعلقة؛ قد تؤثر في صافي الراتب.</p>}
        <div className="payroll-requests"><h3>طلبات الإجازة والإذن والخصم</h3>{requests.length ? <div className="payroll-request-list">{requests.map((request) => { const employee = items.find((item) => item.employee_id === request.employee_id); const type = request.event_type === "leave" ? "إجازة" : request.event_type === "permission" ? "إذن خروج" : request.event_type === "late_permission" ? "إذن تأخير" : request.event_type === "deduction" ? "خصم راتب" : request.event_type; const status = request.status === "pending" ? "معلق" : request.status === "approved" ? "مقبول" : "مرفوض"; return <article key={request.id}><span className={`payroll-request-status ${request.status}`}>{status}</span><div><strong>{employee?.employee_name ?? "موظف خارج الكشف"}</strong><small>{type} · {request.effective_date}{request.end_date && request.end_date !== request.effective_date ? ` إلى ${request.end_date}` : ""}</small>{request.reason && <small>السبب: {request.reason}</small>}{request.decision_reason && <small>سبب القرار: {request.decision_reason}</small>}</div><b>{request.amount != null && Number(request.amount) > 0 ? `${currency(Number(request.amount))} ${request.amount_unit === "LYD" ? "د.ل" : request.amount_unit ?? ""}` : "—"}</b></article>; })}</div> : <p className="payroll-review-empty">لا توجد طلبات مسجلة خلال الفترة.</p>}</div>
      </section>
      <section className="payroll-ledger panel"><header className="payroll-ledger-heading"><div><h2>كشف الموظفين</h2><p>{items.length} موظفًا · {approved ? "معتمد ومقفل" : "مسودة قابلة للمراجعة والتعديل"}</p></div><span className={`payroll-status ${approved ? "approved" : "draft"}`}>{approved ? "معتمد" : "مسودة"}</span></header>
        {missingSalary > 0 && <p className="payroll-warning">يوجد {toWesternDigits(missingSalary)} موظفين دون راتب مسجل. حدّث بيانات الراتب ثم اضغط «تحديث المسودة» قبل الاعتماد.</p>}
        {attendanceNeedsReview > 0 && <p className="payroll-warning">يوجد {toWesternDigits(attendanceNeedsReview)} موظفين لديهم طلب معلّق أو سجل حضور ناقص أو لا توجد لهم سجلات حضور مستوردة. راجع الطلبات وسجل الحضور ثم حدّث الصفحة؛ لم يُحتسب لهم خصم تقديري ولن يمكن اعتماد الكشف قبل حسم هذه الحالات.</p>}
        {negativeNetItems > 0 && <p className="payroll-warning">يوجد {toWesternDigits(negativeNetItems)} موظفين أصبح صافي مسودتهم سالبًا. راجع مبالغ البنود قبل الاعتماد.</p>}
        {items.length ? <div className="payroll-rows">{items.map((item) => {
          const sums = rowTotals(item); const draft = lineDrafts[item.id] ?? { type: "allowance" as const, description: "", amount: "" };
          const estimate = attendanceEstimates.get(item.employee_id)!;
          const estimateLine = findAttendanceEstimateLine(item, month);
          const visibleEstimateAmount = approved && estimateLine ? Number(estimateLine.amount) : estimate.amount;
          return <article key={item.id} className="payroll-row">
            <button className="payroll-row-summary" type="button" aria-expanded={expanded === item.id} onClick={() => setExpanded((current) => current === item.id ? null : item.id)}>
              <span className="payroll-person"><strong>{item.employee_name}</strong><small>{toWesternDigits(item.employee_number)}</small></span>
              <span><small>الأساسي</small><b>{item.salary_amount == null ? "غير مسجل" : `${currency(Number(item.salary_amount))} د.ل`}</b></span>
              <span><small>الإضافات</small><b>{currency(sums.additions)} د.ل</b></span>
              <span><small>الخصومات</small><b className="payroll-amount-negative">{currency(sums.deductions)} د.ل</b></span>
              <span><small>{approved && estimateLine ? "خصم التأخير المعتمد" : "خصم التأخير المقترح"}</small><b className="payroll-estimated-amount">{visibleEstimateAmount != null ? `${currency(visibleEstimateAmount)} د.ل` : item.salary_amount == null ? "الراتب غير مسجل" : estimate.pendingRequests ? "طلب ينتظر القرار" : estimate.reviewEntries.length ? "تحتاج مراجعة" : "سجلات الحضور غير مكتملة"}</b></span>
              <span><small>الصافي</small><b className="payroll-amount-net">{currency(sums.net)} د.ل</b></span>
              <span className="payroll-expand-icon">{expanded === item.id ? "−" : "+"}</span>
            </button>
            {expanded === item.id && <div className="payroll-row-details"><div className="payroll-lines"><h3>تفاصيل الراتب</h3>{item.payroll_lines.length ? item.payroll_lines.map((line) => <div className="payroll-line" key={line.id}><span className={line.line_type === "allowance" ? "positive" : "negative"}>{line.line_type === "allowance" ? "إضافة" : "خصم"}</span><b>{line.description}</b><strong>{currency(Number(line.amount))} د.ل</strong>{line.source_event_id && <small>مرتبط بطلب معتمد</small>}{!approved && !line.source_event_id && <button className="payroll-remove-line" type="button" disabled={busyEmployee === item.id} onClick={() => void removeLine(line, item.id)}>حذف</button>}</div>) : <p>لا توجد إضافات أو خصومات مسجلة.</p>}</div>
              <section className="payroll-attendance-estimate"><header><div><h3>{approved && estimateLine ? "خصم التأخير المعتمد" : "تقدير خصم التأخير"}</h3><p>أول بصمة دخول فقط؛ لا يدخل وقت المغادرة في الحساب.</p></div><span className="payroll-estimate-badge">{visibleEstimateAmount != null ? `${currency(visibleEstimateAmount)} د.ل` : item.salary_amount == null ? "الراتب غير مسجل" : estimate.pendingRequests ? "طلب ينتظر القرار" : estimate.reviewEntries.length ? "تحتاج مراجعة" : "سجلات الحضور غير مكتملة"}</span></header>
                <div className="payroll-estimate-metrics"><span><small>سجلات الحضور المستلمة</small><b>{estimate.attendanceRecordCount}</b></span><span><small>التأخير بعد السماح</small><b>{durationLabel(estimate.lateMinutes)}</b></span><span><small>أيام الخصم حسب اللائحة</small><b>{estimate.deductionDays} يوم</b></span><span><small>أيام إجازة / مأمورية معتمدة</small><b>{estimate.excusedEntries.length} يوم</b></span></div>
                {estimateLine && <p className="payroll-estimate-applied">قيمة خصم التأخير {approved ? "المعتمدة والمقفلة" : "المضافة للمسودة"}: {currency(Number(estimateLine.amount))} د.ل. {approved ? "تظل هذه القيمة هي المرجع بعد الاعتماد." : "إذا تغيّرت بيانات الحضور، احذف البند وأعد إضافته بعد مراجعة الحساب."}</p>}
                {estimate.lateEntries.length > 0 && <div className="payroll-estimate-list"><b>الأيام التي دخلت في الحساب</b>{estimate.lateEntries.map((entry) => <span key={entry.date}><time dir="ltr">{entry.date}</time><span dir="ltr">{entry.firstIn.slice(0, 5)}</span><strong>{durationLabel(entry.minutes)}</strong></span>)}</div>}
                {estimate.excusedEntries.length > 0 && <div className="payroll-estimate-list excused"><b>أيام مستثناة بسبب اعتماد</b>{estimate.excusedEntries.map((entry) => <span key={entry.date}><time dir="ltr">{entry.date}</time><strong>{entry.labels.join("، ")}</strong></span>)}</div>}
                {estimate.permissionEntries.length > 0 && <div className="payroll-estimate-list excused"><b>أذونات التأخير المعتمدة وأثرها</b>{estimate.permissionEntries.map((entry) => <span key={entry.date}><time dir="ltr">{entry.date}</time><strong>الوقت المأذون {entry.expectedTime} · الدخول {entry.firstIn.slice(0, 5)} · استبعاد {durationLabel(entry.minutesExcused)}</strong></span>)}</div>}
                {estimate.approvedOtherEntries.length > 0 && <div className="payroll-estimate-list excused"><b>أذونات الخروج المعتمدة</b>{estimate.approvedOtherEntries.map((entry) => <span key={entry.date}><time dir="ltr">{entry.date}</time><strong>{entry.labels.join("، ")}</strong></span>)}</div>}
                {estimate.pendingRequests > 0 && <p className="payroll-warning">هناك {estimate.pendingRequests} طلب معلّق لهذا الموظف. لم يُحتسب له إعفاء أو خصم تقديري حتى يصدر القرار.</p>}
                {estimate.attendanceRecordCount === 0 && item.attendance_required !== false && <p className="payroll-warning">لا توجد سجلات حضور مستوردة لهذا الموظف في الشهر. لن يُعامل ذلك كغياب أو كحضور كامل؛ ارفع السجلات ثم حدّث المسودة.</p>}
                {estimate.reviewEntries.length > 0 && <div className="payroll-estimate-review"><b>سجلات تحتاج مراجعة ولم تدخل التقدير</b>{estimate.reviewEntries.map((entry) => <span key={entry.date}>{entry.date}{entry.firstIn ? ` · ${entry.firstIn.slice(0, 5)}` : ""} · {entry.reason}</span>)}</div>}
                {estimate.lateMinutes > 0 && <p className="payroll-policy-breakdown">درجة اللائحة: 16–59 دقيقة = ربع يوم، 60–119 = نصف يوم، 120–359 = يوم، 360–479 = يومان، 480–600 = 3 أيام، وأكثر من 600 = 5 أيام. لذلك 5 ساعات و54 دقيقة تُحسب يومًا واحدًا لأنها أقل من 6 ساعات.</p>}
                {!estimateLine && !approved && canManage && estimate.amount != null && estimate.amount > 0 && <button type="button" className="payroll-apply-estimate" disabled={busyEmployee !== null} onClick={() => void addAttendanceEstimate(item, estimate)}>{busyEmployee === item.id ? "جارٍ الإضافة…" : "إضافة الخصم التقديري للمسودة"}</button>}
                {!estimate.lateEntries.length && !estimate.reviewEntries.length && estimate.attendanceRecordCount > 0 && <p className="payroll-estimate-empty">لا توجد دقائق تأخير مسجلة بعد السماح خلال هذا الشهر.</p>}
              </section>
              {!approved && <div className="payroll-add-line"><h3>إضافة بند للمسودة</h3><div className="payroll-add-form"><label>النوع<select value={draft.type} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, type: event.target.value as LineDraft["type"] } }))}><option value="allowance">إضافة</option><option value="deduction">خصم</option></select></label><label>المبلغ بالدينار<input type="number" min="0.01" step="0.01" value={draft.amount} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, amount: event.target.value } }))} placeholder="0.00" /></label><label className="payroll-description">السبب / الوصف<input value={draft.description} onChange={(event) => setLineDrafts((current) => ({ ...current, [item.id]: { ...draft, description: event.target.value } }))} maxLength={500} placeholder="مثال: بدل نقل معتمد" /></label><button type="button" className="primary-button" disabled={busyEmployee === item.id} onClick={() => void addLine(item)}>{busyEmployee === item.id ? "جارٍ الحفظ…" : "إضافة البند"}</button></div><small>يُحفظ اسم من أضاف البند ووقته في سجل التدقيق. لا يمكن تعديله بعد اعتماد الكشف.</small></div>}
            </div>}
          </article>;
        })}</div> : <p className="payroll-empty">المسودة موجودة لكن لا توجد موظفون نشطون أو في إجازة على هذا الفرع.</p>}
        {!approved && <footer className="payroll-run-footer"><span>اعتماد الكشف يقفل التعديلات فقط؛ لا ينفذ صرفًا ماليًا.</span><strong>الصافي: {currency(totals.net)} د.ل</strong></footer>}
      </section>
      <section className="payroll-audit panel"><header className="payroll-ledger-heading"><div><h2>سجل تعديلات واعتماد المسودة</h2><p>من أنشأ الكشف أو عدّل بندًا أو اعتمده، ومتى.</p></div><span>{auditEntries.length} حركة</span></header>{auditEntries.length ? <div className="payroll-audit-list">{auditEntries.map((entry) => { const label = entry.entity_table === "payroll_runs" ? entry.action === "INSERT" ? "إنشاء مسودة" : "اعتماد الكشف" : entry.action === "DELETE" ? "حذف بند يدوي" : entry.action === "UPDATE" ? "تعديل بيانات" : "إضافة بند"; const employee = entry.employee?.full_name || [entry.employee?.first_name, entry.employee?.last_name].filter(Boolean).join(" "); return <article key={entry.id}><span className={`payroll-audit-action ${entry.action.toLowerCase()}`}>{label}</span><div><strong>{employee || entry.actor?.full_name || "مستخدم النظام"}</strong><small>بواسطة {entry.actor?.full_name ?? "مستخدم النظام"} · {new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(new Date(entry.created_at))}</small>{entry.entity_table === "payroll_lines" && typeof entry.new_data?.description === "string" && <small>{entry.new_data.description} · {currency(Number(entry.new_data.amount ?? 0))} د.ل</small>}</div></article>; })}</div> : <p className="payroll-review-empty">لا توجد حركات مسجلة بعد لهذه المسودة.</p>}</section>
    </> : <section className="payroll-empty-state panel"><span aria-hidden="true">د.ل</span><h2>لا توجد مسودة لهذا الشهر</h2><p>أنشئ المسودة لقراءة الرواتب المسجلة والخصومات المعتمدة لهذا الفرع، ثم راجع كل بند قبل الاعتماد.</p>{!branchId ? <small>لا يوجد فرع محدد لهذا الحساب.</small> : <button type="button" className="primary-button" disabled={busy} onClick={() => void createDraft()}>{busy ? "جارٍ تجهيز المسودة…" : "إنشاء مسودة الشهر"}</button>}</section>}
  </>;
}
