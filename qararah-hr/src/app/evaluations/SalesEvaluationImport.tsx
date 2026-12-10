"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { readSheet } from "read-excel-file/browser";
import { useRouter } from "next/navigation";
import { createClient as createBrowserSupabaseClient } from "@/lib/supabase/client";
import { employeeName, type EvaluatedEmployee } from "./evaluation-model";
import { normalizeSalesText, parseSalesSheet, type SalesFileSummary, type SalesImportRecord } from "./sales-import-model";
import "./SalesEvaluationImport.css";
import "./SalesEvaluationImportExtras.css";

type SalesTarget = { goal_id: string; employee_id: string; title: string; target_value: number | null; actual_value: number | null };
type Props = { month: string; employees: EvaluatedEmployee[]; targets: SalesTarget[] };
type FileNotice = { name: string; error: string };
type DriveFile = { id: string; name: string; kind: SalesFileSummary["kind"]; month: string; size: number | null; createdTime: string | null; modifiedTime: string | null };
type DriveUpload = { file: File; kind: SalesFileSummary["kind"] };
type Metric = { employee: EvaluatedEmployee; goalId: string | null; target: number | null; netSales: number; invoiceCount: number; returnedInvoices: number; newCustomers: number; collected: number; collectedMonth: number; sizeOrders: number; stages: Record<string, number> };

const number = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(value);
const dateLabel = (month: string) => {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("ar-LY", { month: "long", year: "numeric", timeZone: "Africa/Tripoli" }).format(new Date(Date.UTC(year, monthNumber - 1, 15)));
};
const monthEnd = (month: string) => {
  const [year, monthNumber] = month.split("-").map(Number);
  return `${year}-${String(monthNumber).padStart(2, "0")}-${String(new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()).padStart(2, "0")}`;
};
const prettyKind: Record<SalesFileSummary["kind"], string> = { invoices: "فواتير المبيعات", customers: "ملف العملاء", ledger: "ملخص التحصيلات والديون", size_entries: "إدخال المقاسات" };

export default function SalesEvaluationImport({ month, employees, targets }: Props) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const targetedEmployees = new Set(targets.filter((target) => target.target_value !== null && /مبيعات/.test(target.title) && !/إجمالي|تراكمي|ربح|الفرع/.test(target.title)).map((target) => target.employee_id));
  const salesEmployees = employees.filter((employee) => employee.status === "active" && (/مبيعات|مندوب/.test(employee.job_title_name) || targetedEmployees.has(employee.id)));
  const [records, setRecords] = useState<SalesImportRecord[]>([]);
  const [files, setFiles] = useState<SalesFileSummary[]>([]);
  const [pendingDriveUploads, setPendingDriveUploads] = useState<DriveUpload[]>([]);
  const [driveFiles, setDriveFiles] = useState<DriveFile[]>([]);
  const [selectedDriveFiles, setSelectedDriveFiles] = useState<string[]>([]);
  const [driveStatus, setDriveStatus] = useState("جارٍ قراءة ملفات الفترة من Google Drive…");
  const [driveBusy, setDriveBusy] = useState(true);
  const [issues, setIssues] = useState<string[]>([]);
  const [fileNotices, setFileNotices] = useState<FileNotice[]>([]);
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("all");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [exporting, setExporting] = useState(false);
  const [savingReviews, setSavingReviews] = useState(false);
  const branches = [...new Map(salesEmployees.map((employee) => [employee.branch_id, employee.branch_name || "فرع غير محدد"])).entries()].sort((a, b) => a[1].localeCompare(b[1], "ar"));

  async function refreshDriveFiles() {
    setDriveBusy(true);
    try {
      const response = await fetch(`/api/sales-drive?month=${encodeURIComponent(month)}`, { cache: "no-store" });
      const data = await response.json() as { files?: DriveFile[]; error?: string };
      if (!response.ok) throw new Error(data.error || "تعذرت قراءة Drive.");
      setDriveFiles(data.files ?? []);
      setSelectedDriveFiles([]);
      setDriveStatus(data.files?.length ? `وجدت ${data.files.length} ملفًا محفوظًا لفترة ${dateLabel(month)}.` : `لا توجد ملفات محفوظة لفترة ${dateLabel(month)}.`);
    } catch (error) {
      setDriveStatus(error instanceof Error ? error.message : "تعذر الاتصال بـ Google Drive.");
    } finally {
      setDriveBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function loadMonthFiles() {
      try {
        const response = await fetch(`/api/sales-drive?month=${encodeURIComponent(month)}`, { cache: "no-store" });
        const data = await response.json() as { files?: DriveFile[]; error?: string };
        if (!response.ok) throw new Error(data.error || "تعذرت قراءة Drive.");
        if (cancelled) return;
        setDriveFiles(data.files ?? []);
        setSelectedDriveFiles([]);
        setDriveStatus(data.files?.length ? `وجدت ${data.files.length} ملفًا محفوظًا لفترة ${dateLabel(month)}.` : `لا توجد ملفات محفوظة لفترة ${dateLabel(month)}.`);
      } catch (error) {
        if (!cancelled) setDriveStatus(error instanceof Error ? error.message : "تعذر الاتصال بـ Google Drive.");
      } finally {
        if (!cancelled) setDriveBusy(false);
      }
    }
    void loadMonthFiles();
    return () => { cancelled = true; };
  }, [month]);

  async function analyzeSelected(selected: File[]) {
    setRecords([]); setFiles([]); setIssues([]); setFileNotices([]); setMappings({}); setMessage("");
    setPendingDriveUploads([]);
    if (!selected.length) return;
    const invalid = selected.filter((file) => !file.name.toLowerCase().endsWith(".xlsx") || file.size > 25 * 1024 * 1024);
    if (selected.length > 12 || selected.reduce((sum, file) => sum + file.size, 0) > 80 * 1024 * 1024) {
      setMessage("اختر 12 ملفًا أو أقل، على ألا يتجاوز إجمالي الحجم 80 ميجابايت."); return;
    }
    setBusy(true); setMessage("جارٍ قراءة الملفات محليًا في هذا المتصفح…");
    const allRecords: SalesImportRecord[] = [];
    const summaries: SalesFileSummary[] = [];
    const uploads: DriveUpload[] = [];
    const readIssues: string[] = [];
    const notices = invalid.map((file) => ({ name: file.name, error: !file.name.toLowerCase().endsWith(".xlsx") ? "الصيغة المطلوبة Excel .xlsx." : "حجم الملف أكبر من 25 ميجابايت." }));
    for (const file of selected.filter((candidate) => !invalid.includes(candidate))) {
      try {
        const sheet = await readSheet(file) as unknown[][];
        const parsed = parseSalesSheet(file.name, sheet);
        allRecords.push(...parsed.records); summaries.push(parsed.summary); uploads.push({ file, kind: parsed.kind }); readIssues.push(...parsed.issues.map((issue) => `${file.name}: ${issue}`));
      } catch (error) {
        notices.push({ name: file.name, error: error instanceof Error ? error.message : "تعذرت قراءة الملف." });
      }
    }
    const groups = [...new Set(allRecords.flatMap((record) => record.kind === "invoice" || record.kind === "customer" ? [record.group] : []))].filter(Boolean);
    setRecords(allRecords); setFiles(summaries); setIssues(readIssues); setFileNotices(notices); setPendingDriveUploads(uploads);
    setMappings(Object.fromEntries(groups.map((group) => [group, ""])));
    setMessage(allRecords.length ? `تمت قراءة ${summaries.length} ملفًا و${allRecords.length.toLocaleString("en-US")} صفًا. اربط مجموعات ERPNext بموظفي المبيعات للمراجعة.` : "لم تُقرأ ملفات صالحة. راجع سبب الفشل بجانب كل ملف.");
    setBusy(false);
  }

  async function chooseFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? []);
    event.target.value = "";
    await analyzeSelected(selected);
  }

  async function loadSelectedDriveFiles() {
    const selected = driveFiles.filter((file) => selectedDriveFiles.includes(file.id));
    if (!selected.length || busy) return;
    setBusy(true); setMessage("جارٍ تنزيل الملفات المختارة من Google Drive…");
    try {
      const downloads = await Promise.all(selected.map(async (file) => {
        const response = await fetch(`/api/sales-drive/${encodeURIComponent(file.id)}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`تعذر تحميل ${file.name}.`);
        const blob = await response.blob();
        return new File([blob], file.name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      }));
      setBusy(false);
      await analyzeSelected(downloads);
      setPendingDriveUploads([]);
      setMessage("تم تحميل ملفات Drive وتحليلها محليًا. اربط مجموعات ERPNext ثم راجع النتائج.");
    } catch (error) {
      setBusy(false);
      setMessage(error instanceof Error ? error.message : "تعذر تحميل الملفات من Drive.");
    }
  }

  async function saveFilesToDrive() {
    if (!pendingDriveUploads.length || driveBusy) return;
    setDriveBusy(true);
    const remaining: DriveUpload[] = [];
    const uploaded: DriveFile[] = [];
    const errors: string[] = [];
    for (const item of pendingDriveUploads) {
      const form = new FormData(); form.append("file", item.file); form.append("kind", item.kind); form.append("month", month);
      try {
        const response = await fetch("/api/sales-drive", { method: "POST", body: form });
        const data = await response.json() as { file?: DriveFile; error?: string };
        if (!response.ok || !data.file) throw new Error(data.error || `تعذر رفع ${item.file.name}.`);
        uploaded.push(data.file);
      } catch (error) {
        remaining.push(item); errors.push(error instanceof Error ? `${item.file.name}: ${error.message}` : item.file.name);
      }
    }
    setPendingDriveUploads(remaining);
    if (uploaded.length) setDriveFiles((current) => [...uploaded, ...current]);
    setDriveStatus(uploaded.length ? `تم حفظ ${uploaded.length} ملفًا في مجلد Google Drive الخاص بمبيعات ${dateLabel(month)}.` : driveStatus);
    setMessage(errors.length ? `تم حفظ ${uploaded.length} ملفًا. تعذر حفظ: ${errors.join("؛ ")}` : `تم حفظ ${uploaded.length} ملفًا في Google Drive. الصفوف والنتائج تبقى خارج Supabase.`);
    setDriveBusy(false);
  }

  const customerGroups = useMemo(() => {
    const grouped = new Map<string, Set<string>>();
    records.forEach((record) => {
      if (record.kind !== "customer") return;
      const key = normalizeSalesText(record.name);
      if (!key) return;
      const groups = grouped.get(key) ?? new Set<string>(); groups.add(record.group); grouped.set(key, groups);
    });
    return grouped;
  }, [records]);

  const metrics = useMemo<Metric[]>(() => salesEmployees.map((employee) => {
    const employeeGroups = new Set(Object.entries(mappings).filter(([, id]) => id === employee.id).map(([group]) => normalizeSalesText(group)));
    const targetCandidates = targets.filter((target) => target.employee_id === employee.id && /مبيعات/.test(target.title) && !/إجمالي|تراكمي|ربح|الفرع/.test(target.title));
    const goal = targetCandidates.sort((a, b) => Number(/شهري/.test(b.title)) - Number(/شهري/.test(a.title)))[0];
    const target = goal?.target_value ?? null;
    const result: Metric = { employee, goalId: goal?.goal_id ?? null, target, netSales: 0, invoiceCount: 0, returnedInvoices: 0, newCustomers: 0, collected: 0, collectedMonth: 0, sizeOrders: 0, stages: {} };
    const seenInvoices = new Set<string>();
    records.forEach((record) => {
      if (record.kind === "invoice" && record.date?.slice(0, 7) === month && employeeGroups.has(normalizeSalesText(record.group))) {
        if (record.docstatus !== 1 || !record.id || seenInvoices.has(record.id)) return;
        seenInvoices.add(record.id);
        const isReturn = /return|مرتجع|اشعار دائن/.test(normalizeSalesText(record.status));
        result.invoiceCount++;
        if (isReturn) { result.netSales -= Math.abs(record.amount ?? 0); result.returnedInvoices++; }
        else result.netSales += record.amount ?? 0;
      }
      if (record.kind === "customer" && record.created?.slice(0, 7) === month && employeeGroups.has(normalizeSalesText(record.group))) result.newCustomers++;
      if (record.kind === "ledger") {
        const groups = customerGroups.get(normalizeSalesText(record.customer));
        if (!groups || groups.size !== 1) return;
        const group = [...groups][0];
        if (!employeeGroups.has(normalizeSalesText(group))) return;
        result.collected += record.paid ?? 0;
        if (record.periodStart === `${month}-01` && record.periodEnd === monthEnd(month)) result.collectedMonth += record.paid ?? 0;
      }
      if (record.kind === "size" && record.docstatus === 1 && record.date?.slice(0, 7) === month) {
        const groups = customerGroups.get(normalizeSalesText(record.customer));
        if (!groups || groups.size !== 1 || !employeeGroups.has(normalizeSalesText([...groups][0]))) return;
        if (result.stages[`__seen:${record.id}`]) return;
        result.stages[`__seen:${record.id}`] = 1;
        result.sizeOrders++;
        const stage = record.status || "مرحلة غير محددة";
        result.stages[stage] = (result.stages[stage] ?? 0) + 1;
      }
    });
    result.netSales = Math.round(result.netSales * 100) / 100;
    result.newCustomers = new Set(records.filter((record) => record.kind === "customer" && record.created?.slice(0, 7) === month && employeeGroups.has(normalizeSalesText(record.group))).map((record) => normalizeSalesText(record.kind === "customer" ? record.name : ""))).size;
    return result;
  // The import is held as immutable React state and replaced as a whole when files change.
  // The React Compiler cannot infer that guarantee through the row parser and record loops below.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  }), [customerGroups, mappings, month, records, salesEmployees, targets]);

  const visible = metrics.filter((metric) => (branch === "all" || metric.employee.branch_id === branch) && normalizeSalesText(`${employeeName(metric.employee)} ${metric.employee.employee_number}`).includes(normalizeSalesText(search)));
  const mappedCount = Object.values(mappings).filter(Boolean).length;
  const activeInvoiceCount = records.filter((record) => record.kind === "invoice" && record.date?.slice(0, 7) === month && record.docstatus === 1).length;
  const totalSales = visible.reduce((sum, metric) => sum + metric.netSales, 0);
  const achievedCount = visible.filter((metric) => metric.target !== null && metric.target > 0 && metric.netSales >= metric.target).length;
  const branchSummaries = [...new Map(visible.map((metric) => [metric.employee.branch_name || "فرع غير محدد", metric.employee.branch_name || "فرع غير محدد"])).keys()].map((name) => {
    const rows = visible.filter((metric) => (metric.employee.branch_name || "فرع غير محدد") === name);
    const target = rows.reduce((sum, metric) => sum + (metric.target ?? 0), 0);
    const sales = rows.reduce((sum, metric) => sum + metric.netSales, 0);
    return { name, target, sales, attainment: target > 0 ? sales / target * 100 : null, employees: rows.length };
  });
  const mappedEmployeeIds = new Set(Object.values(mappings).filter(Boolean));
  const snapshotCount = metrics.filter((metric) => mappedEmployeeIds.has(metric.employee.id) && Boolean(metric.employee.branch_id)).length;

  async function saveReviewSnapshots() {
    const selected = metrics.filter((metric) => mappedEmployeeIds.has(metric.employee.id) && Boolean(metric.employee.branch_id));
    if (!selected.length || savingReviews) { if (!selected.length) setMessage("اربط مجموعة عميل واحدة على الأقل بموظف قبل حفظ النتائج."); return; }
    if (!window.confirm(`سيُحفظ ملخص الفترة ${dateLabel(month)} للموظفين المرتبطين فقط. ستبقى ملفات Excel الأصلية والصفوف التفصيلية في Google Drive، ويعود قرار المدير إلى «بانتظار المراجعة» إذا استوردت البيانات مجددًا.\n\nعدد الملخصات: ${selected.length}\n\nهل تريد الحفظ؟`)) return;
    setSavingReviews(true); setMessage("");
    const sourceFiles = files.map((file) => ({ ...file, drive_file_id: driveFiles.find((driveFile) => driveFile.name === file.name)?.id ?? null }));
    const payload = selected.map((metric) => {
      const attainment = metric.target && metric.target > 0 ? Math.max(0, metric.netSales / metric.target * 100) : null;
      const stages = Object.fromEntries(Object.entries(metric.stages).filter(([stage]) => !stage.startsWith("__seen:")));
      return {
        employee_id: metric.employee.id, branch_id: metric.employee.branch_id, goal_id: metric.goalId, period_month: `${month}-01`,
        target_value: metric.target, actual_value: Math.max(0, metric.netSales), attainment_percent: attainment,
        proposed_score: attainment === null ? null : Math.min(100, Math.max(0, attainment)),
        invoice_count: metric.invoiceCount, returned_invoice_count: metric.returnedInvoices, new_customer_count: metric.newCustomers,
        collected_amount: Math.max(0, metric.collectedMonth), size_order_count: metric.sizeOrders,
        stage_summary: stages, source_files: sourceFiles,
      };
    });
    const { data, error } = await createBrowserSupabaseClient().rpc("save_sales_evaluation_snapshots", { p_rows: payload });
    setMessage(error ? "تعذر حفظ الملخصات. تأكد من تطبيق ترحيل تقييم المبيعات في قاعدة البيانات." : `تم حفظ ${Number(data ?? 0)} ملخصًا. يستطيع مدير الفرع الآن تسجيل قراره من تبويب «مراجعة المبيعات».`);
    if (!error) router.refresh();
    setSavingReviews(false);
  }

  async function exportReport() {
    if (!visible.length || exporting) return;
    setExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("تقييم المبيعات", { views: [{ rightToLeft: true }] });
      sheet.columns = [{ header: "الموظف", key: "name", width: 32 }, { header: "الرقم الوظيفي", key: "code", width: 20 }, { header: "الفرع", key: "branch", width: 22 }, { header: "المستهدف د.ل", key: "target", width: 18 }, { header: "صافي المبيعات د.ل", key: "sales", width: 20 }, { header: "تحقيق المستهدف %", key: "attainment", width: 18 }, { header: "الدرجة المقترحة /100", key: "score", width: 20 }, { header: "قرار مدير الفرع", key: "decision", width: 24 }, { header: "فواتير", key: "invoices", width: 12 }, { header: "عملاء جدد", key: "customers", width: 14 }, { header: "تحصيل للفترة المرفقة د.ل", key: "collected", width: 25 }, { header: "إدخالات مقاسات", key: "size", width: 18 }];
      visible.forEach((metric) => {
        const attainment = metric.target && metric.target > 0 ? Math.max(0, metric.netSales / metric.target * 100) : null;
        sheet.addRow({ name: employeeName(metric.employee), code: metric.employee.employee_number, branch: metric.employee.branch_name, target: metric.target, sales: metric.netSales, attainment, score: attainment === null ? null : Math.min(100, Math.max(0, attainment)), decision: "بانتظار قرار المدير بعد حفظ الملخص", invoices: metric.invoiceCount, customers: metric.newCustomers, collected: metric.collectedMonth || metric.collected, size: metric.sizeOrders });
      });
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF244B70" } }; sheet.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }];
      const mappingSheet = workbook.addWorksheet("مطابقة المجموعات", { views: [{ rightToLeft: true }] });
      mappingSheet.columns = [{ header: "مجموعة العميل في ERPNext", key: "group", width: 36 }, { header: "الموظف المرتبط", key: "employee", width: 36 }, { header: "الرقم الوظيفي", key: "code", width: 20 }, { header: "الحالة", key: "state", width: 22 }];
      Object.entries(mappings).forEach(([group, employeeId]) => { const employee = salesEmployees.find((candidate) => candidate.id === employeeId); mappingSheet.addRow({ group, employee: employee ? employeeName(employee) : "—", code: employee?.employee_number ?? "—", state: employee ? "مرتبطة" : "مستبعدة / غير مرتبطة" }); });
      const sourceSheet = workbook.addWorksheet("مصادر البيانات", { views: [{ rightToLeft: true }] });
      sourceSheet.columns = [{ header: "نوع الملف", key: "kind", width: 30 }, { header: "اسم الملف", key: "name", width: 75 }, { header: "الصفوف المقروءة", key: "rows", width: 18 }, { header: "الفترة", key: "period", width: 36 }, { header: "ملاحظات قراءة", key: "issues", width: 18 }];
      files.forEach((file) => sourceSheet.addRow({ kind: prettyKind[file.kind], name: file.name, rows: file.rows, period: file.period, issues: file.issues }));
      fileNotices.forEach((notice) => sourceSheet.addRow({ kind: "فشل القراءة", name: notice.name, rows: 0, period: notice.error, issues: 1 }));
      [mappingSheet, sourceSheet].forEach((tab) => { tab.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } }; tab.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF244B70" } }; tab.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }]; });
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = url; anchor.download = `تقييم-مبيعات-${month}.xlsx`; anchor.click(); URL.revokeObjectURL(url);
    } catch { setMessage("تعذر تجهيز ملف Excel. يمكنك طباعة المعاينة من المتصفح."); }
    finally { setExporting(false); }
  }

  return <section className="sales-import-workspace" dir="rtl">
    <header className="sales-import-hero"><div><span>تقييم الأداء / المبيعات</span><h2>استيراد وحساب المبيعات</h2><p>ارفع تقارير ERPNext للفترة، راجع مطابقة أسماء المجموعات، ثم احفظ ملخصًا يراجعه مدير الفرع.</p></div><div className="sales-import-month"><small>فترة الحساب</small><strong>{dateLabel(month)}</strong></div></header>
    <div className="sales-import-privacy" role="note"><b>خصوصية الملفات:</b> تحفظ ملفات Excel الأصلية في مجلد Google Drive خاص، وتُنزّل للموارد البشرية للتحليل داخل المتصفح. لا تُحفظ الصفوف في Supabase؛ المنظومة تحفظ ملخصًا رقميًا وبيانات مصدر الملف وقرار مدير الفرع فقط.</div>
    <section className="sales-import-drive"><header><div><h3>ملفات محفوظة في Google Drive · {dateLabel(month)}</h3><p>{driveStatus}</p></div><button type="button" onClick={() => void refreshDriveFiles()} disabled={driveBusy}>{driveBusy ? "جارٍ الاتصال…" : "تحديث الملفات"}</button></header>{driveFiles.length > 0 && <><div className="sales-import-drive-list">{driveFiles.map((file) => <label key={file.id}><input type="checkbox" checked={selectedDriveFiles.includes(file.id)} onChange={(event) => setSelectedDriveFiles((current) => event.target.checked ? [...current, file.id] : current.filter((id) => id !== file.id))}/><span><b>{prettyKind[file.kind]}</b><small>{file.name}</small></span><small>{file.size ? `${(file.size / 1024 / 1024).toFixed(1)} MB` : "—"}</small></label>)}</div><button type="button" onClick={() => void loadSelectedDriveFiles()} disabled={!selectedDriveFiles.length || busy || driveBusy}>{busy ? "جارٍ التحميل…" : `تحليل الملفات المحددة (${selectedDriveFiles.length})`}</button></>}</section>
    <section className="sales-import-upload"><div><h3>ملفات ERPNext الجديدة</h3><p>اختر عدة ملفات معًا: فاتورة المبيعات، العملاء، ملخص التحصيل، وإدخال المقاسات.</p></div><input ref={input} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple onChange={chooseFiles} disabled={busy}/><button type="button" onClick={() => input.current?.click()} disabled={busy}>{busy ? "جارٍ التحليل…" : files.length ? "اختيار ملفات أخرى" : "اختيار ملفات Excel"}</button></section>
    {pendingDriveUploads.length > 0 && <div className="sales-import-drive-save"><span>{pendingDriveUploads.length} ملفًا صالحًا جاهزًا للحفظ في Drive. التحميل إلى Drive لا يرسل الصفوف إلى Supabase.</span><button type="button" onClick={() => void saveFilesToDrive()} disabled={driveBusy}>{driveBusy ? "جارٍ الحفظ…" : "حفظ الملفات في Google Drive"}</button></div>}
    {message && <p className="sales-import-message" role="status">{message}</p>}
    {(files.length > 0 || fileNotices.length > 0) && <section className="sales-import-files"><h3>نتيجة قراءة الملفات</h3><div className="sales-import-file-grid">{files.map((file) => <article key={`${file.name}:${file.kind}`}><b>{prettyKind[file.kind]}</b><span>{file.name}</span><small>{number(file.rows)} صف · الفترة: {file.period}{file.issues ? ` · ${file.issues} ملاحظات` : ""}</small></article>)}{fileNotices.map((item) => <article className="failed" key={item.name}><b>تعذرت القراءة</b><span>{item.name}</span><small>{item.error}</small></article>)}</div></section>}
    {issues.length > 0 && <details className="sales-import-issues"><summary>{number(issues.length)} صفوف تحتاج مراجعة قبل الاستخدام</summary><ul>{issues.slice(0, 40).map((issue, index) => <li key={`${index}:${issue}`}>{issue}</li>)}</ul>{issues.length > 40 && <small>يُعرض أول 40 تنبيهًا.</small>}</details>}
    {records.length > 0 && <>
      <section className="sales-import-metrics"><article><small>فواتير معتمدة في الفترة</small><b>{number(activeInvoiceCount)}</b></article><article><small>صافي مبيعات الموظفين الظاهرين</small><b>{number(totalSales)} <i>د.ل</i></b></article><article><small>موظفون بلغوا الهدف</small><b>{number(achievedCount)} / {number(visible.length)}</b></article><article><small>مجموعات ERP المرتبطة</small><b>{number(mappedCount)} / {number(Object.keys(mappings).length)}</b></article></section>
      <section className="sales-import-branch-summary"><h3>ملخص الفروع</h3><p>يعرض هذا الملخص مجموع أهداف المبيعات الفردية والنتائج المسجلة لموظفي الفرع ضمن المعاينة، ولا يعتمد هدف الفرع الرسمي أو نتيجة أداء المدير.</p><div><table><thead><tr><th>الفرع</th><th>عدد الموظفين</th><th>مجموع أهداف المبيعات الفردية</th><th>صافي المبيعات</th><th>تحقيق الأهداف</th></tr></thead><tbody>{branchSummaries.map((row) => <tr key={row.name}><th>{row.name}</th><td>{number(row.employees)}</td><td>{row.target ? `${number(row.target)} د.ل` : "—"}</td><td>{number(row.sales)} د.ل</td><td>{row.attainment === null ? "لا توجد أهداف مرتبطة" : `${row.attainment.toFixed(1)}%`}</td></tr>)}</tbody></table></div></section>
      <section className="sales-import-method"><h3>طريقة احتساب الدرجة المقترحة</h3><p><b>نسبة تحقيق المبيعات</b> = صافي الفواتير المعتمدة في الشهر ÷ هدف المبيعات الشهري × 100.</p><p><b>درجة المبيعات المقترحة من 100</b> = نسبة التحقيق، بحد أقصى 100. المرتجعات المعتمدة تُطرح، والمسودات والملغاة لا تدخل في الحساب.</p><small>هذه درجة بند المبيعات فقط وليست التقييم الوظيفي الكامل. التحصيل والعملاء الجدد ومراحل المقاسات تظهر كمؤشرات منفصلة؛ لا تتحول إلى نقاط آلية لعدم اعتماد أوزان ومعاييرها بعد.</small></section>
      {Object.keys(mappings).length > 0 && <section className="sales-import-mapping"><header><div><h3>مطابقة مجموعات العملاء بمندوبي المبيعات</h3><p>اختر الموظف الذي تمثله كل مجموعة في ERPNext. اترك المجموعة غير المرتبطة مستبعدة من درجات الموظفين.</p></div><span>{mappedCount} مربوطة</span></header><div className="sales-import-mapping-grid">{Object.entries(mappings).map(([group, employeeId]) => <label key={group}><span>{group}</span><select value={employeeId} onChange={(event) => setMappings((current) => ({ ...current, [group]: event.target.value }))}><option value="">غير مرتبطة / استبعاد</option>{salesEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} · {employee.employee_number}</option>)}</select></label>)}</div></section>}
      <section className="sales-import-table-section"><header><div><h3>المعاينة والنتيجة المقترحة</h3><p>احفظ ملخص الموظفين المرتبطين بمجموعات ERPNext لإرساله إلى قائمة مراجعة مدير الفرع. الحفظ لا يعتمد التقييم ولا يحدّث هدف الموظف تلقائيًا.</p></div><div className="sales-import-actions"><button type="button" onClick={() => void saveReviewSnapshots()} disabled={!snapshotCount || savingReviews}>{savingReviews ? "جارٍ حفظ الملخصات…" : `حفظ ملخصات للمراجعة (${snapshotCount})`}</button><button type="button" onClick={() => void exportReport()} disabled={exporting || !visible.length}>{exporting ? "جارٍ تجهيز Excel…" : "تصدير Excel"}</button><button type="button" onClick={() => window.print()} disabled={!visible.length}>طباعة</button></div></header><div className="sales-import-filters"><label>بحث الموظف<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="الاسم أو الرقم الوظيفي"/></label><label>الفرع<select value={branch} onChange={(event) => setBranch(event.target.value)}><option value="all">كل الفروع</option>{branches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label></div><div className="sales-import-table-wrap"><table><thead><tr><th>الموظف / الفرع</th><th>المستهدف الشهري</th><th>صافي المبيعات</th><th>تحقيق الهدف</th><th>درجة المبيعات المقترحة</th><th>فواتير / مرتجعات</th><th>عملاء جدد</th><th>التحصيل في فترة الملف</th><th>إدخالات المقاسات وحالاتها</th></tr></thead><tbody>{visible.map((metric) => {
        const attainment = metric.target && metric.target > 0 ? Math.max(0, metric.netSales / metric.target * 100) : null;
        const score = attainment === null ? null : Math.min(100, Math.max(0, attainment));
        const stages = Object.entries(metric.stages).filter(([stage]) => !stage.startsWith("__seen:"));
        return <tr key={metric.employee.id}><td data-label="الموظف / الفرع"><b>{employeeName(metric.employee)}</b><small>{metric.employee.employee_number} · {metric.employee.branch_name || "—"}</small></td><td data-label="المستهدف الشهري">{metric.target === null ? <span className="sales-import-missing">لا يوجد هدف شهري</span> : `${number(metric.target)} د.ل`}</td><td data-label="صافي المبيعات">{number(metric.netSales)} د.ل</td><td data-label="تحقيق الهدف">{attainment === null ? "—" : `${attainment.toFixed(1)}%`}</td><td data-label="درجة المبيعات المقترحة">{score === null ? <span className="sales-import-missing">لا يمكن الحساب</span> : <strong className="sales-import-score">{score.toFixed(1)}<small>/100</small></strong>}</td><td data-label="فواتير / مرتجعات">{number(metric.invoiceCount)} / {number(metric.returnedInvoices)}</td><td data-label="عملاء جدد">{number(metric.newCustomers)}</td><td data-label="التحصيل في فترة الملف">{metric.collectedMonth > 0 ? `${number(metric.collectedMonth)} د.ل · شهري` : metric.collected > 0 ? `${number(metric.collected)} د.ل · فترة الملف` : "—"}</td><td data-label="إدخالات المقاسات وحالاتها">{metric.sizeOrders ? <>{number(metric.sizeOrders)}<small>{stages.map(([stage, count]) => `${stage}: ${number(count)}`).join(" · ")}</small></> : "—"}</td></tr>;
      })}</tbody></table>{!visible.length && <p className="sales-import-empty">لا توجد نتائج تطابق البحث والفرع.</p>}</div></section>
      <p className="sales-import-limitations">التحصيل من كشف الملخص يُعرض لفترة الملف الموجودة باسم Excel؛ لا يُنسب إلى شهر التقييم إلا إذا كان الملف يغطي الشهر كاملًا. تجنّب رفع كشوف تحصيل بفترات متداخلة حتى لا يتكرر المبلغ. عدد العملاء الجدد يُحسب من تاريخ الإنشاء ومجموعة العميل. إدخالات المقاسات تُعد مرة واحدة لكل رقم مستند، لكن لا تُحسب مدة الانتقال بين المراحل لعدم وجود سجل تاريخي لتغييرات الحالة.</p>
    </>}
    {!salesEmployees.length && <p className="sales-import-empty">لم يظهر موظفون بصفة مسؤول مبيعات أو مندوب مبيعات ضمن الموظفين المصرح بعرضهم.</p>}
  </section>;
}
