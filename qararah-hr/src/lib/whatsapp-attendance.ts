import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { tripoliDate } from "@/lib/qararah-exchange";

type Employee = { id: string; full_name: string | null; first_name: string; last_name: string | null;
  employee_number: string; branch_id: string | null; hired_on: string | null; status: string };
type Branch = { id: string; name: string; is_active: boolean };
type Punch = { employee_id: string; branch_id: string | null; import_id: string | null; first_in: string | null; status: string };
type Schedule = { branch_id: string; start_time: string | null };
type Event = { employee_id: string; effective_date: string; end_date: string | null };
type Import = { id: string; branch_id: string | null; imported_at: string };

const minutes = (value: string | null) => {
  const match = value?.match(/^(\d{1,2}):(\d{2})/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

export async function attendanceOptionsMenu() {
  const { data, error } = await createAdminClient().from("branches").select("name,is_active").eq("is_active", true).order("name");
  if (error || !data) throw new Error("تعذر قراءة فروع الحضور.");
  const names = data.map(item => String(item.name)).filter(Boolean);
  return ["خيارات تقرير الحضور:", "أرسل 0 لكل الفروع اليوم.", "لاختيار فرع اكتب اسمه كما يظهر:",
    ...names.map(name => `• ${name}`),
    "مثال: 0 فرع السبعة لليوم، 0 فرع السبعة 16 ليوم 16 هذا الشهر، أو 0 فرع السبعة 16 9 ليوم 16 سبتمبر.",
    "ويمكنك إرسال 0 16 9 لعرض كل الفروع في هذا التاريخ."].join("\n");
}

export async function buildTodayAttendanceReport(reportDate = tripoliDate(), requestedBranch: string | null = null) {
  const db = createAdminClient();
  const today = tripoliDate();
  const weekday = (new Date(`${reportDate}T12:00:00Z`).getUTCDay() + 1) % 7;
  const start = `${reportDate}T00:00:00+02:00`;

  async function allPages<T>(query: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>) {
    const result: T[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await query(offset, offset + 999);
      if (error || !Array.isArray(data)) throw new Error("تعذر قراءة بيانات الحضور من قاعدة الموارد البشرية.");
      const page = data as T[];
      result.push(...page);
      if (page.length < 1000) return result;
    }
  }

  const [employees, branches, punches, schedules, leaves, imports] = await Promise.all([
    allPages<Employee>((from, to) => db.from("employees").select("id,full_name,first_name,last_name,employee_number,branch_id,hired_on,status")
      .eq("attendance_required", true).order("id").range(from, to)),
    allPages<Branch>((from, to) => db.from("branches").select("id,name,is_active").order("id").range(from, to)),
    allPages<Punch>((from, to) => db.from("attendance_records").select("employee_id,branch_id,import_id,first_in,status")
      .eq("attendance_date", reportDate).order("id").range(from, to)),
    allPages<Schedule>((from, to) => db.from("branch_work_schedules").select("branch_id,start_time")
      .eq("weekday", weekday).order("branch_id").range(from, to)),
    allPages<Event>((from, to) => db.from("hr_events").select("employee_id,effective_date,end_date").eq("status", "approved")
      .eq("event_type", "leave").lte("effective_date", reportDate).or(`end_date.is.null,end_date.gte.${reportDate}`)
      .order("id").range(from, to)),
    allPages<Import>((from, to) => db.from("attendance_imports").select("id,branch_id,imported_at")
      .lte("period_start", reportDate).gte("period_end", reportDate).gte("imported_at", start)
      .order("id").range(from, to)),
  ]);

  let selectedBranch: Branch | null = null;
  if (requestedBranch) {
    const active = branches.filter(branch => branch.is_active);
    const exact = active.filter(branch => branch.name === requestedBranch);
    const folded = active.filter(branch => branch.name.toLocaleLowerCase() === requestedBranch.toLocaleLowerCase());
    const matches = exact.length ? exact : folded;
    if (matches.length !== 1) throw new Error("اسم فرع الحضور غير واضح. أرسل 0 خيارات واكتب الاسم كما يظهر.");
    selectedBranch = matches[0];
  }
  const punchByEmployee = new Map(punches.map(punch => [punch.employee_id, punch]));
  const approvedLeave = new Set(leaves.filter(leave => (leave.end_date || leave.effective_date) >= reportDate)
    .map(leave => leave.employee_id));
  const scheduleByBranch = new Map(schedules.map(schedule => [schedule.branch_id, schedule.start_time]));
  const importsById = new Map(imports.map(item => [item.id, item.branch_id]));
  const importedBranches = new Set(punches.filter(punch => punch.import_id &&
    importsById.get(punch.import_id) === punch.branch_id).map(punch => punch.branch_id));
  const branchNames = new Map(branches.map(branch => [branch.id, branch.name]));
  const grouped = new Map<string | null, Employee[]>();
  for (const branch of branches) if (branch.is_active && (!selectedBranch || branch.id === selectedBranch.id)) grouped.set(branch.id, []);
  for (const employee of employees) {
    if (selectedBranch && employee.branch_id !== selectedBranch.id) continue;
    if ((employee.hired_on && employee.hired_on > reportDate) ||
        (employee.status !== "active" && !punchByEmployee.has(employee.id))) continue;
    const group = grouped.get(employee.branch_id) || [];
    group.push(employee);
    grouped.set(employee.branch_id, group);
  }
  const sections: string[] = [];
  let lateCount = 0;
  let absentCount = 0;
  let missingCount = 0;
  let uncoveredCount = 0;
  for (const [branchId, workers] of [...grouped.entries()].sort((a, b) =>
    (branchNames.get(a[0] || "") || "فرع غير محدد").localeCompare(branchNames.get(b[0] || "") || "فرع غير محدد", "ar"))) {
    const title = branchNames.get(branchId || "") || "فرع غير محدد";
    if (!workers.length) { sections.push(`📍 ${title}: لا يوجد موظفون نشطون مطلوب منهم البصمة.`); continue; }
    const scheduled = branchId && scheduleByBranch.has(branchId) ? scheduleByBranch.get(branchId)! : weekday === 6 ? null : "09:00";
    if (!scheduled) { sections.push(`📍 ${title}: يوم راحة حسب جدول الفرع.`); continue; }
    const late: string[] = [];
    const absent: string[] = [];
    const missing: string[] = [];
    for (const employee of workers) {
      const punch = punchByEmployee.get(employee.id);
      const name = employee.full_name || [employee.first_name, employee.last_name].filter(Boolean).join(" ");
      const display = `${name} (${employee.employee_number || "بدون كود"})`;
      const actual = minutes(punch?.first_in || null);
      const expected = minutes(scheduled);
      if (actual !== null && expected !== null && actual > expected + 15) late.push(`${display} — ${punch?.first_in?.slice(0, 5)}، ${actual - expected - 15} دقيقة`);
      else if (punch?.status === "absent" && !approvedLeave.has(employee.id)) absent.push(display);
      else if (!punch?.first_in && !approvedLeave.has(employee.id)) missing.push(display);
    }
    lateCount += late.length; absentCount += absent.length; missingCount += missing.length;
    const uploaded = Boolean(branchId && importedBranches.has(branchId));
    if (!uploaded) uncoveredCount++;
    const lines = [`📍 ${title}`, ...(uploaded ? [] : [reportDate === today ?
      "لم يُرفع تقرير اليوم لهذا الفرع. البيانات غير مكتملة." :
      `لم يُرفع تقرير يغطي ${reportDate} لهذا الفرع. البيانات غير مكتملة.`]),
      `المتأخرون (${late.length}):`, ...(late.length ? late : ["لا يوجد متأخرون مسجلون"]),
      `غياب مسجل (${absent.length}):`, ...(absent.length ? absent : ["لا يوجد غياب مسجل"]),
      `بلا بصمة (${missing.length}):`, ...(missing.length ? missing : ["لا يوجد"])];
    sections.push(lines.join("\n"));
  }
  const text = [`حضور ${reportDate} — ${selectedBranch?.name || "جميع الفروع"}`,
    `المتأخرون: ${lateCount} | غياب مسجل: ${absentCount} | بلا بصمة: ${missingCount}`,
    `فروع لم يُرفع تقرير يغطي التاريخ لها: ${uncoveredCount}`,
    "التأخير بعد 15 دقيقة سماح حسب جدول الفرع الحالي. الإجازة المعتمدة مستثناة من الغياب وبلا بصمة.",
    "الأسماء وفق سجلات الموظفين الحالية والموظفين الذين لهم سجل في التاريخ المطلوب.", ...sections].join("\n\n");
  return { text, source: "Supabase HR" };
}
