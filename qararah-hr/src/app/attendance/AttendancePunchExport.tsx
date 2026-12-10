"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { toWesternDigits } from "@/lib/digits";

const DAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"] as const;
const FRIDAY = 5;
const BRANCHES = [
  { label: "التعمير", aliases: ["التعمير"] },
  { label: "إنباك-", aliases: ["النباك", "انبك", "إنباك"] },
  { label: "GR", aliases: ["gr"] },
  { label: "الرئيسى", aliases: ["الرئيسي", "الرئيسى", "الإدارة الرئيسية مصراتة"] },
  { label: "فرع السبعةVIP", aliases: ["vip", "السبعة", "السبعة & vip", "مصنع قص vip"] },
  { label: "وادى الربيع", aliases: ["وادي الربيع", "وادى الربيع"] },
  { label: "عين زارة", aliases: ["عين زارة"] },
];

type Employee = {
  id: string; employee_number: string | null; zkt_user_id: string | null;
  full_name: string | null; first_name: string; last_name: string | null;
  status: string; hired_on: string | null; attendance_required?: boolean; branch_id: string | null; branch: { name: string } | null;
};
type Punch = {
  employee_id: string; attendance_date: string; first_in: string | null; last_out: string | null;
  total_work: string | null; status: string; exception_note: string | null;
};
type HREvent = { id: string; employee_id: string; event_type: string; effective_date: string; end_date: string | null; reason: string | null; status: string; decision_by: string | null; decision_at: string | null; approved_by: string | null; approved_at: string | null; decision_reason: string | null };
type HREventApprovalStep = { event_id: string; step_order: number; approver_role: string; status: string; decided_by: string | null; decided_at: string | null; reason: string | null };
type BranchWorkSchedule = { branch_id: string; weekday: number; start_time: string | null; end_time: string | null };

const attendanceFilterLabels = { all: "كل السجلات", present: "الحضور", late: "التأخير", absent: "الغياب بلا إجازة معتمدة", incomplete: "البصمة الناقصة", requests: "الإجازات والأذونات" } as const;
type AttendanceFilter = keyof typeof attendanceFilterLabels;

const normalize = (value: string) => value.trim().toLocaleLowerCase("ar").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/^شركة\s+قرارة\s+/, "").replace(/^فرع\s+/, "").replace(/[&\s-]/g, "");
const minuteOf = (value?: string | null) => {
  if (!value) return null;
  const match = value.match(/(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};
const shortTime = (value?: string | null) => value ? toWesternDigits(value.slice(0, 5)) : "";
const hoursBetween = (start: string | null, end: string | null) => {
  const a = minuteOf(start), b = minuteOf(end);
  if (a === null || b === null || b < a) return "";
  const duration = b - a;
  return `${Math.floor(duration / 60)}:${String(duration % 60).padStart(2, "0")}`;
};
const dayName = (date: string) => DAYS[new Date(`${date}T12:00:00`).getDay()];
const decisionTimestamp = (value: string | null) => value ? toWesternDigits(new Intl.DateTimeFormat("ar-LY", { timeZone: "Africa/Tripoli", dateStyle: "short", timeStyle: "short" }).format(new Date(value))) : "—";
const dateRange = (from: string, to: string) => {
  const dates: string[] = [];
  const cursor = new Date(`${from}T12:00:00Z`);
  const last = new Date(`${to}T12:00:00Z`);
  while (cursor <= last && dates.length < 93) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
};

export default function AttendancePunchExport({ from, to }: { from: string; to: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reportFilter, setReportFilter] = useState<AttendanceFilter>("all");

  async function exportReport() {
    if (busy || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return;
    setBusy(true);
    setMessage("");
    try {
      const dates = dateRange(from, to);
      if (!dates.length || dates.length >= 93) throw new Error("الفترة يجب ألا تتجاوز 92 يومًا.");
      const supabase = createClient();
      const [{ data: employeeRows, error: employeeError }, firstPunchPage] = await Promise.all([
        supabase.from("employees").select("id,employee_number,zkt_user_id,full_name,first_name,last_name,status,hired_on,attendance_required,branch_id,branch:branches(name)").order("employee_number"),
        supabase.from("attendance_records").select("employee_id,attendance_date,first_in,last_out,total_work,status,exception_note").gte("attendance_date", from).lte("attendance_date", to).order("attendance_date").range(0, 999),
      ]);
      if (employeeError) throw employeeError;
      if (firstPunchPage.error) throw firstPunchPage.error;

      const employees = (employeeRows ?? []) as unknown as Employee[];
      const scheduleBranchIds = [...new Set(employees.map((employee) => employee.branch_id).filter((id): id is string => Boolean(id)))];
      const scheduleResult = scheduleBranchIds.length ? await supabase.from("branch_work_schedules").select("branch_id,weekday,start_time,end_time").in("branch_id", scheduleBranchIds) : { data: [], error: null };
      const savedSchedules = new Map<string, BranchWorkSchedule>((scheduleResult.data ?? []).map((row) => [`${row.branch_id}:${row.weekday}`, row as BranchWorkSchedule]));
      const scheduleForDate = (employee: Employee, date: string) => {
        const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
        const scheduleWeekday = (weekday + 1) % 7; // Saturday=0 ... Friday=6
        const saved = employee.branch_id ? savedSchedules.get(`${employee.branch_id}:${scheduleWeekday}`) : undefined;
        if (saved) return { start: shortTime(saved.start_time), end: shortTime(saved.end_time) };
        return { start: scheduleWeekday === 6 ? "" : "09:00", end: scheduleWeekday <= 4 ? "17:30" : scheduleWeekday === 5 ? "14:30" : "" };
      };
      const punches = [...((firstPunchPage.data ?? []) as Punch[])];
      for (let offset = punches.length; punches.length > 0 && punches.length % 1000 === 0; offset += 1000) {
        const { data, error } = await supabase.from("attendance_records").select("employee_id,attendance_date,first_in,last_out,total_work,status,exception_note").gte("attendance_date", from).lte("attendance_date", to).order("attendance_date").range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as Punch[];
        punches.push(...page);
        if (page.length < 1000) break;
      }
      const events: HREvent[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from("hr_events")
          .select("id,employee_id,event_type,effective_date,end_date,reason,status,decision_by,decision_at,approved_by,approved_at,decision_reason")
          .in("event_type", ["leave", "late_permission", "permission", "mission"])
          .lte("effective_date", to)
          .or(`end_date.is.null,end_date.gte.${from}`)
          .order("effective_date", { ascending: false })
          .range(offset, offset + 999);
        if (error) throw error;
        const page = (data ?? []) as HREvent[];
        events.push(...page);
        if (page.length < 1000) break;
      }
      const approvalSteps: HREventApprovalStep[] = [];
      const eventIds = events.map((event) => event.id);
      for (let offset = 0; offset < eventIds.length; offset += 200) {
        const { data, error } = await supabase.from("hr_event_approval_steps")
          .select("event_id,step_order,approver_role,status,decided_by,decided_at,reason")
          .in("event_id", eventIds.slice(offset, offset + 200)).order("step_order");
        if (error) throw error;
        approvalSteps.push(...((data ?? []) as HREventApprovalStep[]));
      }
      const decisionProfileIds = [...new Set([
        ...events.flatMap((event) => [event.decision_by, event.approved_by]),
        ...approvalSteps.map((step) => step.decided_by),
      ].filter((id): id is string => Boolean(id)))];
      const decisionNames = new Map<string, string>();
      for (let offset = 0; offset < decisionProfileIds.length; offset += 200) {
        const { data, error } = await supabase.from("profiles").select("id,full_name").in("id", decisionProfileIds.slice(offset, offset + 200));
        if (error) throw error;
        for (const profile of data ?? []) decisionNames.set(profile.id, profile.full_name || "مسؤول غير مسمى");
      }
      const approvalStepsByEvent = new Map<string, HREventApprovalStep[]>();
      for (const step of approvalSteps) approvalStepsByEvent.set(step.event_id, [...(approvalStepsByEvent.get(step.event_id) ?? []), step]);
      const eventLabels: Record<string, string> = { leave: "إجازة", late_permission: "إذن تأخير", permission: "إذن خروج / استئذان", mission: "مأمورية" };
      const eventStatusLabels: Record<string, string> = { approved: "معتمد", pending: "قيد المراجعة", rejected: "مرفوض" };
      const eventsByEmployeeDay = new Map<string, HREvent[]>();
      for (const event of events) {
        if (!eventLabels[event.event_type] || !eventStatusLabels[event.status]) continue;
        const firstDate = event.effective_date < from ? from : event.effective_date;
        const lastDate = (event.end_date ?? event.effective_date) > to ? to : (event.end_date ?? event.effective_date);
        for (const date of dates) {
          if (date < firstDate || date > lastDate) continue;
          const key = `${event.employee_id}:${date}`;
          eventsByEmployeeDay.set(key, [...(eventsByEmployeeDay.get(key) ?? []), event]);
        }
      }
      const eventsForDay = (employeeId: string, date: string) => eventsByEmployeeDay.get(`${employeeId}:${date}`) ?? [];
      const punchesByEmployeeDay = new Map(punches.map((punch) => [`${punch.employee_id}:${punch.attendance_date}`, punch]));
      const matchesFilter = (employee: Employee, date: string) => {
        const punch = punchesByEmployeeDay.get(`${employee.id}:${date}`);
        const dayEvents = eventsForDay(employee.id, date);
        const approvedLeave = dayEvents.some((event) => event.event_type === "leave" && event.status === "approved");
        const scheduledStart = minuteOf(scheduleForDate(employee, date).start);
        const late = employee.attendance_required !== false && scheduledStart !== null && minuteOf(punch?.first_in) !== null ? Math.max(0, minuteOf(punch?.first_in)! - scheduledStart - 15) : 0;
        switch (reportFilter) {
          case "present": return Boolean(punch && ["present", "late", "on_mission"].includes(punch.status));
          case "late": return late > 0;
          case "absent": return employee.attendance_required !== false && (!punch || punch.status === "absent") && !approvedLeave;
          case "incomplete": return punch?.status === "incomplete";
          case "requests": return dayEvents.length > 0;
          default: return true;
        }
      };
      const employeesWithPunches = new Set(punches.map((punch) => punch.employee_id));
      const activeEmployees = employees.filter((employee) => employee.attendance_required !== false && (employee.status === "active" || employeesWithPunches.has(employee.id)));
      const grouped = new Map<string, Employee[]>();
      for (const employee of activeEmployees) {
        const branchName = employee.branch?.name ?? "فرع غير محدد";
        const normalized = normalize(branchName);
          const config = BRANCHES.find((item) => item.aliases.some((alias) => normalized === normalize(alias)));
        const sheetName = config?.label ?? branchName;
        grouped.set(sheetName, [...(grouped.get(sheetName) ?? []), employee]);
      }

      const reportBranches = [...grouped.entries()]
        .map(([branchName, branchEmployees]) => [branchName, branchEmployees.filter((employee) => dates.some((date) => {
          const weekday = new Date(`${date}T12:00:00`).getDay();
          return weekday !== FRIDAY && (!employee.hired_on || employee.hired_on <= date) && matchesFilter(employee, date);
        }))] as const)
        .filter(([, branchEmployees]) => branchEmployees.length > 0);
      if (!reportBranches.length) {
        setMessage(`لا توجد سجلات تطابق فلتر «${attendanceFilterLabels[reportFilter]}» في الفترة المحددة.`);
        return;
      }

      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = "نظام الموارد البشرية - قرارة";
      workbook.created = new Date();
      const navy = "FF123B5D", teal = "FF167D75", pale = "FFF1F5F9", ink = "FF334155";
      let exportedEmployees = 0;

      for (const [branchName, branchEmployees] of reportBranches) {
        const sheet = workbook.addWorksheet(branchName.slice(0, 31), { views: [{ rightToLeft: true, state: "frozen", ySplit: 6 }] });
        sheet.mergeCells("A1:R1");
        sheet.getCell("A1").value = `تقرير الحضور والانصراف - ${branchName}`;
        sheet.getCell("A1").font = { bold: true, size: 16, color: { argb: "FFFFFFFF" } };
        sheet.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: navy } };
        sheet.getCell("A1").alignment = { horizontal: "center", vertical: "middle" };
        sheet.getRow(1).height = 32;
        sheet.mergeCells("A2:R2");
        sheet.getCell("A2").value = `الفترة: ${from} إلى ${to}  |  الفلتر: ${attendanceFilterLabels[reportFilter]}  |  سماح الدخول: 15 دقيقة  |  الخروج المبكر بلا سماح  |  الجمعة عطلة`;
        sheet.getCell("A2").alignment = { horizontal: "center", vertical: "middle" };
        sheet.getCell("A2").font = { size: 10, color: { argb: ink } };
        sheet.getRow(2).height = 24;
        const summaryEmployees = grouped.get(branchName) ?? branchEmployees;
        const branchEmployeeIds = new Set(summaryEmployees.map((employee) => employee.id));
        const branchEvents = events.filter((event) => branchEmployeeIds.has(event.employee_id) && eventLabels[event.event_type]);
        const requestSummary = ["approved", "pending", "rejected"].map((status) => `${eventStatusLabels[status]}: ${branchEvents.filter((event) => event.status === status).length}`).join("  |  ");
        const missingPunchCount = summaryEmployees.reduce((total, employee) => total + dates.filter((date) => {
          const weekday = new Date(`${date}T12:00:00`).getDay();
          if (weekday === FRIDAY || (employee.hired_on && employee.hired_on > date)) return false;
          const punch = punchesByEmployeeDay.get(`${employee.id}:${date}`);
          const approvedLeave = eventsForDay(employee.id, date).some((event) => event.event_type === "leave" && event.status === "approved");
          return employee.attendance_required !== false && (!punch || punch.status === "absent") && !approvedLeave;
        }).length, 0);
        sheet.mergeCells("A3:F3"); sheet.getCell("A3").value = `ملخص الفترة · الطلبات: ${requestSummary}`;
        sheet.mergeCells("G3:L3"); sheet.getCell("G3").value = `غياب بلا بصمة أو إجازة معتمدة: ${missingPunchCount} يومًا`;
        sheet.mergeCells("M3:R3"); sheet.getCell("M3").value = "الأخضر معتمد · الأحمر مرفوض · الأصفر قيد المراجعة · البنفسجي لقرارات متعددة";
        for (const address of ["A3", "G3", "M3"]) {
          const cell = sheet.getCell(address);
          cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
          cell.font = { bold: true, size: 9, color: { argb: navy } };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F0F8" } };
        }
        sheet.getRow(3).height = 28;
        sheet.mergeCells("A4:R4");
        sheet.getCell("A4").value = "التأخير يُحسب بعد 15 دقيقة سماح من بداية الدوام المحفوظة للفرع. الانصراف المبكر يُحسب مباشرة من نهاية الدوام بلا سماح. الإجازة المعتمدة تستثنى من تنبيه الغياب؛ أما الإذن فلا يعفي من البصمة اليومية.";
        sheet.getCell("A4").alignment = { horizontal: "center", vertical: "middle", wrapText: true };
        sheet.getCell("A4").font = { italic: true, size: 9, color: { argb: "FF0F766E" } };
        sheet.getRow(4).height = 30;

        sheet.mergeCells("A5:E5"); sheet.getCell("A5").value = "بيانات الموظف واليوم";
        sheet.mergeCells("F5:H5"); sheet.getCell("F5").value = "الدوام الرسمي";
        sheet.mergeCells("I5:K5"); sheet.getCell("I5").value = "الحضور الفعلي";
        sheet.getCell("L5").value = "الطلب";
        sheet.getCell("M5").value = "الملاحظات";
        sheet.mergeCells("N5:P5"); sheet.getCell("N5").value = "التأخير والانصراف";
        sheet.mergeCells("Q5:R5"); sheet.getCell("Q5").value = "إجمالي التأخير خلال الفترة";
        ["م", "كود البصمة", "اسم الموظف", "التاريخ", "اليوم", "بداية الدوام", "نهاية الدوام", "ساعات الدوام", "وقت الحضور", "وقت الانصراف", "ساعات العمل", "نوع الإذن وحالته", "السبب وملاحظة البصمة", "تأخير (دقيقة)", "مبكر (دقيقة)", "إضافي (دقيقة)", "عدد الأيام", "دقيقة"].forEach((value, index) => { sheet.getCell(6, index + 1).value = value; });
        for (const rowNum of [5, 6]) {
          const row = sheet.getRow(rowNum);
          row.height = rowNum === 5 ? 28 : 36;
          row.eachCell((cell) => { cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: teal } }; cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
        }

        branchEmployees.sort((a, b) => (a.employee_number ?? "").localeCompare(b.employee_number ?? "", "en", { numeric: true }));
        let rowNo = 0;
        for (const employee of branchEmployees) {
          const employeeDates = dates.filter((date) => {
            const weekday = new Date(`${date}T12:00:00`).getDay();
            return weekday !== FRIDAY && (!employee.hired_on || employee.hired_on <= date);
          });
          const startRow = sheet.rowCount + 1;
          let lateDays = 0, lateMinutes = 0;
          for (const date of employeeDates) {
            const punch = punchesByEmployeeDay.get(`${employee.id}:${date}`);
            const scheduleForDay = scheduleForDate(employee, date);
            const scheduledStart = scheduleForDay.start;
            const scheduledEnd = scheduleForDay.end;
            const actualIn = minuteOf(punch?.first_in), actualOut = minuteOf(punch?.last_out);
            const late = employee.attendance_required === false || actualIn === null ? 0 : Math.max(0, actualIn - (minuteOf(scheduledStart) ?? 0) - 15);
            const early = employee.attendance_required === false || actualOut === null ? 0 : Math.max(0, (minuteOf(scheduledEnd) ?? 0) - actualOut);
            const overtime = employee.attendance_required === false || actualOut === null ? 0 : Math.max(0, actualOut - (minuteOf(scheduledEnd) ?? 0));
            const dayEvents = eventsForDay(employee.id, date);
            const approverRoleLabels: Record<string, string> = { branch_manager: "مدير الفرع", auditor: "مراجع الحسابات", hr: "الموارد البشرية" };
            const requestStatus = dayEvents.map((event) => {
              const eventSteps = approvalStepsByEvent.get(event.id) ?? [];
              const stepDetails = eventSteps.filter((step) => step.status !== "skipped").map((step) => `${approverRoleLabels[step.approver_role] ?? "المسؤول"}: ${step.decided_by ? decisionNames.get(step.decided_by) ?? "مسؤول غير مسمى" : "المكلف بالمراجعة"} · ${step.status === "pending" ? "بانتظار القرار" : eventStatusLabels[step.status] ?? step.status}${step.decided_at ? ` · ${decisionTimestamp(step.decided_at)}` : ""}`);
              const finalDecisionBy = event.decision_by || event.approved_by;
              const finalDecisionAt = event.decision_at || event.approved_at;
              const fallbackDetail = finalDecisionBy ? `القرار بواسطة: ${decisionNames.get(finalDecisionBy) ?? "مسؤول غير مسمى"} · ${decisionTimestamp(finalDecisionAt)}` : "";
              return [`${eventLabels[event.event_type]} · ${eventStatusLabels[event.status] ?? event.status}`, ...stepDetails, ...(!stepDetails.length && fallbackDetail ? [fallbackDetail] : [])].join("\n");
            }).join("\n\n");
            const reasons = dayEvents.flatMap((event) => [event.reason?.trim(), event.decision_reason?.trim(), ...(approvalStepsByEvent.get(event.id) ?? []).map((step) => step.reason?.trim())]).filter((reason): reason is string => Boolean(reason));
            const approvedLeave = dayEvents.some((event) => event.event_type === "leave" && event.status === "approved");
            const statusNote = approvedLeave && punch?.status === "absent" ? "" : punch?.status === "leave" ? "إجازة" : punch?.status === "absent" ? "غياب" : punch?.status === "incomplete" ? "بصمة ناقصة" : punch?.status === "needs_review" ? "تحتاج مراجعة" : "";
            const note = [...reasons, statusNote, punch?.exception_note, employee.attendance_required !== false && !punch && !approvedLeave ? "لا توجد بصمة مسجلة" : ""].filter(Boolean).join(" - ");
            if (!matchesFilter(employee, date)) continue;
            if (late > 0) { lateDays++; lateMinutes += late; }
            const fullName = employee.full_name || [employee.first_name, employee.last_name].filter(Boolean).join(" ");
            const actualWork = punch?.total_work ? punch.total_work.slice(0, 5) : hoursBetween(punch?.first_in ?? null, punch?.last_out ?? null);
            const row = sheet.addRow([++rowNo, toWesternDigits(employee.zkt_user_id ?? employee.employee_number ?? "—"), toWesternDigits(fullName), date, dayName(date), scheduledStart, scheduledEnd, hoursBetween(`${scheduledStart}:00`, `${scheduledEnd}:00`), shortTime(punch?.first_in), shortTime(punch?.last_out), actualWork, toWesternDigits(requestStatus), toWesternDigits(note), late || "", early || "", overtime || "", "", ""]);
            row.height = Math.max(25, Math.min(90, 22 + requestStatus.split("\n").length * 12));
            row.eachCell((cell) => { cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true }; cell.font = { size: 9, color: { argb: ink } }; cell.border = { bottom: { style: "hair", color: { argb: "FFE2E8F0" } } }; });
            row.getCell(3).alignment = { horizontal: "right", vertical: "middle" };
            row.getCell(12).alignment = { horizontal: "center", vertical: "middle", wrapText: true };
            row.getCell(13).alignment = { horizontal: "right", vertical: "middle", wrapText: true };
            if (rowNo % 2 === 0) row.eachCell((cell) => { cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: pale } }; });
            if (dayEvents.length) {
              const statuses = new Set(dayEvents.map((event) => event.status));
              const colors = statuses.size > 1
                ? { fill: "FFF3E8FF", font: "FF6941A5" }
                : statuses.has("approved") ? { fill: "FFEAF7EF", font: "FF21814E" }
                  : statuses.has("rejected") ? { fill: "FFFFEEEE", font: "FFB23D48" }
                    : { fill: "FFFFF6DF", font: "FF9B741A" };
              row.getCell(12).fill = { type: "pattern", pattern: "solid", fgColor: { argb: colors.fill } };
              row.getCell(12).font = { bold: true, size: 9, color: { argb: colors.font } };
            }
          }
          const endRow = sheet.rowCount;
          if (endRow >= startRow) {
            sheet.mergeCells(`Q${startRow}:Q${endRow}`);
            sheet.mergeCells(`R${startRow}:R${endRow}`);
            sheet.getCell(`Q${startRow}`).value = lateDays;
            sheet.getCell(`R${startRow}`).value = lateMinutes;
            for (const col of [17, 18]) {
              const cell = sheet.getCell(startRow, col);
              cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
              cell.font = { bold: true, size: 10, color: { argb: navy } };
              cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F0F8" } };
            }
            exportedEmployees++;
          }
        }
        const totalRow = sheet.addRow(["", "", "", "", "", "", "", "", "", "", "", "", "إجمالي دقائق التأخير بالفرع", "", "", "", "", ""]);
        sheet.mergeCells(`M${totalRow.number}:P${totalRow.number}`);
        const branchLate = branchEmployees.reduce((sum, employee) => sum + dates.reduce((employeeTotal, date) => {
          const punch = punchesByEmployeeDay.get(`${employee.id}:${date}`);
          const weekday = new Date(`${date}T12:00:00`).getDay();
          if (weekday === FRIDAY || !punch?.first_in || (employee.hired_on && employee.hired_on > date)) return employeeTotal;
          const mins = minuteOf(punch.first_in);
          return employeeTotal + (mins === null ? 0 : Math.max(0, mins - 540));
        }, 0), 0);
        totalRow.getCell(17).value = branchLate;
        totalRow.getCell(18).value = "دقيقة";
        totalRow.eachCell((cell) => { cell.font = { bold: true, color: { argb: navy }, size: 10 }; cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F0F8" } }; cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
        [7, 14, 26, 14, 12, 14, 14, 13, 13, 13, 14, 26, 38, 14, 14, 14, 14, 12].forEach((width, index) => { sheet.getColumn(index + 1).width = width; });
        sheet.autoFilter = { from: "A6", to: `R${sheet.rowCount - 1}` };
        sheet.views = [{ rightToLeft: true, state: "frozen", ySplit: 6 }];
        sheet.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9, margins: { left: 0.25, right: 0.25, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.5 } };
        sheet.getColumn(3).alignment = { horizontal: "right", vertical: "middle", wrapText: true };
      }

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `تقرير-الحضور-والانصراف-${from}-${to}.xlsx`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage(`تم تصدير تقرير ${toWesternDigits(exportedEmployees)} موظفًا · ${attendanceFilterLabels[reportFilter]}.`);
    } catch (error) {
      setMessage(error instanceof Error ? `تعذر إعداد التقرير: ${error.message}` : "تعذر إعداد التقرير.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="monthly-tardiness-action">
    <label className="attendance-export-filter"><span>تصفية التقرير</span><select value={reportFilter} onChange={(event) => setReportFilter(event.target.value as AttendanceFilter)} disabled={busy}>{Object.entries(attendanceFilterLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <button type="button" className="monthly-tardiness-button" onClick={exportReport} disabled={busy} aria-label="استخراج تقرير الحضور والانصراف">
      <span className="monthly-tardiness-icon" aria-hidden="true">▦</span>
      <span className="monthly-tardiness-button-copy"><strong>{busy ? "جارٍ تجهيز التقرير…" : "الحضور والانصراف"}</strong><small>تقرير الموارد البشرية · {from} – {to}</small></span>
      <span className="monthly-tardiness-download" aria-hidden="true">↓</span>
    </button>
    {message && <span className="monthly-tardiness-message" role="status">{message}</span>}
  </div>;
}
