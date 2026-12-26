"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import type { InventoryAnalysis, InventoryItemResult, InventoryStatus, ItemOrigin } from "@/lib/inventory-analysis";
import { calendarPeriodStart, inventoryMonths } from "@/lib/inventory-months";
import { inventoryComparison, inventoryTransfers } from "@/lib/inventory-comparison";

type Branch = { id: string; name: string; configured: boolean };
type Saved = { id: string; created_at: string; branch_ids: string[]; period_from: string; period_to: string;
  status: "draft" | "approved"; approved_at: string | null };
type Loaded = { id: string; status: "draft" | "approved"; report: InventoryAnalysis; approved_at?: string | null };
type FxRate = { month: string; lyd_per_usd: number; updated_at: string };
type MonthState = { month: string; from: string; to: string; verified: string[]; missing: string[] };
const datasets = [
  { id: "stock_balance", label: "الرصيد" },
  { id: "stock_ledger", label: "الحركات" },
  { id: "sales_register", label: "المبيعات" },
] as const;
const statusNames: Record<InventoryStatus, string> = { severe: "ركود شديد", stagnant: "راكد", no_sale: "دون بيع بالفترة",
  slow: "بطيء الحركة", recent: "حديث التوفر", active: "نشط", unconfirmed: "غير مؤكد", none: "دون رصيد موجب" };
const number = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
function money(value: number | null | undefined) { return value == null ? "—" : number.format(value); }
function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export default function InventoryAnalysisWorkspace({ branches, canManage }: { canManage: boolean; branches: Branch[] }) {
  const first = branches.find(branch => branch.id === "enbaak" && branch.configured)?.id ??
    branches.find(branch => branch.configured)?.id ?? branches[0]?.id ?? "enbaak";
  const [branch, setBranch] = useState(first);
  const [sourceMode, setSourceMode] = useState<"auto" | "live" | "drive">("auto");
  const [period, setPeriod] = useState("6");
  const [from, setFrom] = useState(calendarPeriodStart(today(), 6));
  const [to, setTo] = useState(today());
  const [oldDollar, setOldDollar] = useState(7);
  const [currentDollar, setCurrentDollar] = useState(11.5);
  const [loadingPercent, setLoadingPercent] = useState(0);
  const [slowPercent, setSlowPercent] = useState(10);
  const [targetCoverageMonths, setTargetCoverageMonths] = useState(2);
  const [maxRows, setMaxRows] = useState("30");
  const [filter, setFilter] = useState("targets");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [upload, setUpload] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [savingItem, setSavingItem] = useState("");
  const [fxRates, setFxRates] = useState<FxRate[]>([]);
  const [fxMonth, setFxMonth] = useState(today().slice(0, 7));
  const [fxRate, setFxRate] = useState(11.5);
  const [savingFx, setSavingFx] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const [importDone, setImportDone] = useState(0);
  const [importTotal, setImportTotal] = useState(0);
  const [importSteps, setImportSteps] = useState<Record<string, { status: "ok" | "error"; detail: string }>>({});
  const [monthStates, setMonthStates] = useState<MonthState[]>([]);
  const [monthChecking, setMonthChecking] = useState(false);
  const [driveConfigured, setDriveConfigured] = useState<boolean | null>(null);
  const [extractStage, setExtractStage] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [previousId, setPreviousId] = useState("");
  const stopImport = useRef(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const report = loaded?.report;
  const periodMonths = useMemo(() => {
    try { return inventoryMonths(from, to).map(item => item.month); }
    catch { return []; }
  }, [from, to]);
  const fxByMonth = useMemo(() => new Map(fxRates.map(rate => [rate.month, Number(rate.lyd_per_usd)])), [fxRates]);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  async function refreshSaved() {
    const response = await fetch("/api/qararah365/inventory-analysis", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "تعذر قراءة التقارير السابقة.");
    setSaved(body.rows);
  }
  useEffect(() => {
    let active = true;
    void fetch("/api/qararah365/inventory-analysis", { cache: "no-store" })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; })
      .then(body => { if (active) setSaved(body.rows); })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, []);
  async function refreshFx() {
    const response = await fetch("/api/qararah365/inventory-analysis/fx-rates", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "تعذر قراءة أسعار الدولار.");
    setFxRates(body.rates || []);
  }
  useEffect(() => {
    if (!canManage) return;
    let active = true;
    void fetch("/api/qararah365/inventory-analysis/fx-rates", { cache: "no-store" })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; })
      .then(body => { if (active) {
        setFxRates(body.rates || []);
        const current = (body.rates || []).find((rate: FxRate) => rate.month === today().slice(0, 7));
        if (current) setCurrentDollar(Number(current.lyd_per_usd));
      } })
      .catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [canManage]);
  useEffect(() => {
    if (!canManage || branch === "all") return;
    let active = true;
    queueMicrotask(() => { if (active) { setMonthChecking(true); setMonthStates([]); setDriveConfigured(null); } });
    const query = new URLSearchParams({ branch, from, to });
    void fetch(`/api/qararah365/inventory-analysis/import?${query}`, { cache: "no-store" })
      .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; })
      .then(body => { if (active) { setMonthStates(body.months || []); setDriveConfigured(Boolean(body.configured)); } })
      .catch(() => { if (active) { setMonthStates([]); setDriveConfigured(null); } })
      .finally(() => { if (active) setMonthChecking(false); });
    return () => { active = false; };
  }, [branch, from, to, canManage]);
  async function saveFx(event: FormEvent) {
    event.preventDefault(); setSavingFx(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/qararah365/inventory-analysis/fx-rates", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ month: fxMonth, rate: fxRate }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر حفظ سعر الدولار.");
      await refreshFx();
      if (fxMonth === to.slice(0, 7)) setCurrentDollar(fxRate);
      setMessage(`حُفظ سعر ${fxMonth}. استخرج تقريراً جديداً لتطبيقه.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر حفظ سعر الدولار."); }
    finally { setSavingFx(false); }
  }
  async function refreshMonths() {
    if (branch === "all") { setMonthStates([]); setDriveConfigured(null); return; }
    setMonthChecking(true);
    const query = new URLSearchParams({ branch, from, to });
    try {
      const response = await fetch(`/api/qararah365/inventory-analysis/import?${query}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر فحص الأشهر المحفوظة.");
      setMonthStates(body.months || []); setDriveConfigured(Boolean(body.configured));
    } finally { setMonthChecking(false); }
  }
  async function importMonths() {
    setImportBusy(true); stopImport.current = false; setError(""); setMessage(""); setImportSteps({});
    setImportDone(0); setImportTotal(0);
    let done = 0, failed = 0;
    const failures: string[] = [];
    try {
      const selected = branch === "all" ? branches.filter(item => item.configured).map(item => item.id) : [branch];
      const periods = inventoryMonths(from, to);
      if (!selected.length) throw new Error("لا يوجد فرع مهيأ للاستيراد.");
      const total = selected.length * periods.length * datasets.length;
      setImportTotal(total);
      const readiness = await fetch(`/api/qararah365/inventory-analysis/import?${new URLSearchParams({
        branch: selected[0], from, to,
      })}`, { cache: "no-store" });
      const readinessBody = await readiness.json();
      if (!readiness.ok) throw new Error(readinessBody.error || "تعذر فحص Google Drive.");
      if (!readinessBody.configured) throw new Error("اربط Google Drive أولاً لحفظ الأشهر.");
      importLoop: for (const branchId of selected) for (const period of periods) for (const dataset of datasets) {
        if (stopImport.current) break importLoop;
        const key = `${branchId}:${period.month}:${dataset.id}`;
        setImportProgress(`${branchId} · ${period.month} · ${dataset.label} · ${done + failed + 1}/${total}`);
        try {
          const response = await fetch("/api/qararah365/inventory-analysis/import", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ branch: branchId, month: period.month, dataset: dataset.id }),
          });
          const body = await response.json();
          if (!response.ok || !body.results?.length) throw new Error(body.error || "تعذر استيراد المصدر.");
          done++;
          setImportSteps(current => ({ ...current, [key]: {
            status: "ok", detail: body.results[0].status === "existing" ? "نسخة سليمة محفوظة" :
              `تم الحفظ · ${body.results[0].rows} صف`,
          } }));
        } catch (cause) {
          failed++;
          const detail = cause instanceof Error ? cause.message : "تعذر الاستيراد.";
          failures.push(`${branchId} · ${period.month} · ${dataset.label}: ${detail}`);
          setImportSteps(current => ({ ...current, [key]: { status: "error", detail } }));
        }
        setImportDone(done + failed);
      }
      await refreshMonths();
      if (failures.length) setError(failures.slice(0, 5).join("؛ "));
      setMessage(stopImport.current ? `توقف الاستيراد بعد ${done + failed} من ${total} مصادر.` :
        `اكتملت المحاولة: ${done} مصدر سليم، ${failed} مصدر تعذر. يمكن إعادة الاستيراد لاستكمال الناقص.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر الاستيراد."); }
    finally { setImportBusy(false); setImportProgress(""); }
  }
  function choosePeriod(value: string) {
    setPeriod(value);
    if (value !== "custom") { const end = today(); setTo(end); setFrom(calendarPeriodStart(end, Number(value)));
      const rate = fxByMonth.get(end.slice(0, 7)); if (rate) setCurrentDollar(rate); }
  }
  async function extract(event: FormEvent) {
    event.preventDefault(); setBusy(true); setElapsed(0); setExtractStage("جارٍ فحص النسخ المحفوظة وجلب البيانات المطلوبة…");
    setError(""); setMessage("");
    try {
      const configured = branches.filter(item => item.configured).map(item => item.id);
      const response = await fetch("/api/qararah365/inventory-analysis", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          branches: branch === "all" ? configured : [branch], sourceMode, from, to, oldDollar,
          currentDollar, loadingPercent, slowPercent, targetCoverageMonths,
        }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر استخراج التقرير.");
      setExtractStage("اكتمل التحليل؛ جارٍ تحديث قائمة التقارير…");
      setLoaded(body); await refreshSaved();
      setMessage(body.report.summary.partial ? "تم حفظ تقرير مسودة جزئي؛ راجع حالة المصادر والبيانات قبل الاعتماد." :
        "تم استخراج التقرير وحفظه كمسودة قابلة للمراجعة.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر استخراج التقرير."); }
    finally { setBusy(false); setExtractStage(""); }
  }
  async function openSaved(id: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/qararah365/inventory-analysis?id=" + encodeURIComponent(id), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setLoaded(body);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر فتح التقرير."); }
    finally { setBusy(false); }
  }
  async function approve() {
    if (!loaded || loaded.report.summary.partial) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/qararah365/inventory-analysis", { method: "PATCH",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: loaded.id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setLoaded({ ...loaded, status: "approved", approved_at: body.approved_at });
      await refreshSaved(); setMessage("تم اعتماد نسخة التقرير وحفظ وقت الاعتماد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر الاعتماد."); }
    finally { setBusy(false); }
  }
  async function setOrigin(item: InventoryItemResult, origin: ItemOrigin, dollarShare: number,
    purchaseMonth: string | null = item.fxBasis === "manual" ? item.purchaseMonth : null) {
    setSavingItem(item.branchId + item.code); setError("");
    try {
      const response = await fetch("/api/qararah365/inventory-analysis/settings", { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          branch: item.branchId, item: item.code, origin, dollarShare, purchaseMonth,
        }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setMessage(`حُفظ منشأ ${item.code}. استخرج تقريراً جديداً لتطبيق التعديل على الأسعار وحفظه.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر حفظ منشأ الصنف."); }
    finally { setSavingItem(""); }
  }
  async function uploadExcel() {
    if (!upload) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const form = new FormData(); form.set("file", upload); form.set("branch", branch === "all" ? first : branch);
      form.set("from", from); form.set("to", to); form.set("oldDollar", String(oldDollar));
      form.set("currentDollar", String(currentDollar)); form.set("loadingPercent", String(loadingPercent));
      form.set("slowPercent", String(slowPercent)); form.set("targetCoverageMonths", String(targetCoverageMonths));
      const response = await fetch("/api/qararah365/inventory-analysis/upload", { method: "POST", body: form });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setLoaded(body); await refreshSaved(); setMessage("تم حفظ ملف Excel كمسودة. دون سجل مبيعات وحركات موثوق، يبقى الركود غير مؤكد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر استيراد Excel."); }
    finally { setBusy(false); }
  }
  async function exportExcel() {
    if (!report) return;
    setExporting(true); setError("");
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      const sheet = book.addWorksheet("تحليل المخزون", { views: [{ rightToLeft: true }] });
      sheet.addRow(["تحليل المخزون والتوصيات — قرارة 365"]);
      sheet.addRow(["الفترة", report.options.from, report.options.to, "تاريخ الاستخراج", report.generatedAt,
        "حالة التقرير", loaded?.status === "approved" ? "معتمد" : "مسودة"]);
      sheet.addRow(["قيمة ERPNext الرسمية", report.summary.officialValue, "القيمة المؤهلة للتحليل", report.summary.totalValue,
        "دون خروج في الفترة", report.summary.noOutValue, "راكد مؤكد", report.summary.stagnantValue,
        "بطيء الحركة", report.summary.slowValue, "نسبة المستهدف", report.summary.targetPercent ?? "غير متاحة"]);
      sheet.addRow(["فرق تكلفة الإحلال التقديري للمخزون", report.summary.replacementDifferenceValue ?? "غير متاح",
        "أصناف بسعر شهر معلوم", report.summary.fxMonthlyCount ?? 0,
        "أصناف بتقدير يحتاج مراجعة", report.summary.fxEstimatedCount ?? 0]);
      sheet.addRow(["المصدر", ...report.sources.map(source => `${source.branch}: ${source.source.kind} (${source.source.asOf})`)]);
      sheet.addRow(["اكتمال الأشهر", ...report.sources.map(source => source.source.coverage ?
        `${source.branch}: ${source.source.coverage.completeMonths}/${source.source.coverage.totalMonths} · ${source.source.coverage.missing.join("؛ ")}` :
        `${source.branch}: قراءة مباشرة أو رفع يدوي`)]);
      sheet.addRow(["أسعار الدولار الشهرية المستخدمة", ...Object.entries(report.options.monthlyDollar ?? {})
        .sort(([a], [b]) => a.localeCompare(b)).map(([month, rate]) => `${month}: ${rate}`)]);
      sheet.addRow([]);
      const columnHeader = sheet.addRow(["الفرع", "الكود", "الصنف", "المجموعة", "المستودعات", "الوحدة", "الافتتاحي", "الداخل", "الخارج",
        "الرصيد", "القيمة د.ل", "تكلفة التقييم للوحدة", "صافي بيع الفترة", "آخر بيع", "آخر خروج مؤهل",
        "مدة دون بيع بالأيام", "مدة دون خروج بالأيام", "خروج مؤهل بالفترة", "التصنيف", "منشأ الصنف", "نسبة الدولار %", "تكلفة إحلال تقديرية", "حد تغطية التكلفة",
        "شهر الشراء", "سعر الدولار المستخدم", "أساس السعر", "ملاحظة سعر الدولار", "فرق التكلفة للوحدة", "فرق قيمة الرصيد",
        "قيمة الإحلال", "سعر البيع الحالي بوحدة المخزون", "قائمة الأسعار", "فرق السعر عن الإحلال",
        "مساحة وحدة المخزون م²", "تكلفة التقييم للمتر المربع", "التوصية", "ملاحظات البيانات"]);
      for (const item of report.items) sheet.addRow([item.branch, item.code, item.name, item.group, item.warehouses.join("، "),
        item.unit, item.openingQty, item.inQty, item.outQty, item.qty, item.value, item.unitCost,
        item.netSold, item.lastSale, item.lastOut, item.daysWithoutSale, item.daysWithoutOut,
        item.qualifiedOutQty, statusNames[item.status], item.origin,
        item.dollarShare, item.replacementCost, item.suggestedFloor, item.purchaseMonth, item.fxRateUsed,
        item.fxBasis, item.fxNote, item.costDifference, item.replacementValueDifference, item.replacementValue,
        item.currentSellingPrice, item.sellingPriceList, item.priceGap, item.areaM2PerUnit, item.costPerM2,
        item.recommendation, item.issues.join("؛ ")]);
      sheet.columns.forEach(column => { column.width = 20; });
      columnHeader.font = { bold: true, color: { argb: "FFFFFFFF" } };
      columnHeader.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      download(new Blob([new Uint8Array(await book.xlsx.writeBuffer())]), `Qararah-Inventory-Analysis-${report.options.to}.xlsx`);
    } catch { setError("تعذر تصدير Excel."); }
    finally { setExporting(false); }
  }
  const visible = useMemo(() => {
    const rows = report?.items.filter(item => filter === "all" ||
      filter === "targets" && ["severe", "stagnant", "slow"].includes(item.status) ||
      filter === item.status) ?? [];
    return maxRows === "all" ? rows : rows.slice(0, Number(maxRows));
  }, [report, filter, maxRows]);
  const transfers = useMemo(() => report ? inventoryTransfers(report).slice(0, 30) : [], [report]);
  const comparison = useMemo(() => report && report.sources.length > 1 ? inventoryComparison(report) : [], [report]);

  return <main className="bi-page page-content inventory-analysis" dir="rtl">
    <header className="ia-hero"><div><p className="bi-eyebrow">قرارة 365 — إدارة المخزون</p>
      <h1>تحليل المخزون والتوصيات</h1><p>تحليل الرصيد الرسمي وصافي المبيعات، مع بيان مصدر البيانات وحدود التأكد قبل أي قرار.</p></div>
      <Image src="/qararah-mark.jpeg" alt="شعار قرارة" width={68} height={68} /></header>
    {canManage && <>
    <div className="ia-navigation">
      <button type="button" onClick={() => { setImportOpen(true); void refreshMonths().catch(cause => setError(cause.message)); }}>استيراد البيانات</button>
      <button type="button" onClick={() => { setImportOpen(false); document.getElementById("analysis-report")?.scrollIntoView({ behavior: "smooth" }); }}>الرجوع للتقرير</button>
    </div>
    {importOpen && <section className="ia-import" aria-label="استيراد البيانات الشهرية">
      <h2>استيراد أشهر الفترة إلى Google Drive</h2>
      <p>يُحفظ رصيد المخزون وسجل الحركة والمبيعات لكل شهر منفصلاً. الأشهر السليمة السابقة تُستخدم من جديد، والشهر الحالي يُجلب من ERPNext عند الاستيراد. إذا انقطع الاتصال يمكن استكمال الأشهر الناقصة لاحقاً.</p>
      <div className="ia-import-actions">
        <button type="button" disabled={importBusy} onClick={() => void importMonths()}>{importBusy ? "جارٍ الاستيراد…" : "استيراد الأشهر الناقصة"}</button>
        <button type="button" disabled={importBusy || branch === "all"} onClick={() => void refreshMonths().catch(cause => setError(cause.message))}>فحص النسخ المحفوظة</button>
        {importBusy && <button type="button" onClick={() => { stopImport.current = true; }}>إيقاف بعد المصدر الحالي</button>}
      </div>
      {importProgress && <p role="status">جارٍ استيراد {importProgress}</p>}
      {importTotal > 0 && <div className="ia-progress"><progress max={importTotal} value={importDone} />
        <span>{importDone} من {importTotal} مصادر فُحصت</span></div>}
      {Object.keys(importSteps).length > 0 && <div className="ia-step-list" aria-live="polite">{Object.entries(importSteps).map(([key, step]) =>
        <span key={key} className={step.status === "ok" ? "ia-step-ok" : "ia-step-error"}>{key.replaceAll(":", " · ")}: {step.detail}</span>)}</div>}
      {branch !== "all" && monthChecking && <p role="status">جارٍ فحص الأشهر المحفوظة…</p>}
      {branch !== "all" && driveConfigured === false && <p className="bi-error">Google Drive غير مهيأ لحفظ الأشهر في هذا الخادم.</p>}
      {branch === "all" && <p>لرؤية حالة كل شهر بالتفصيل، اختر فرعاً واحداً في قائمة الفرع أعلاه.</p>}
      {branch !== "all" && monthStates.length > 0 && <div className="ia-month-grid">{monthStates.map(item => <div key={item.month}>
        <strong>{item.month}</strong><span>{item.verified.length}/3 مصادر محفوظة</span>
        {datasets.map(dataset => <small key={dataset.id} className={item.verified.includes(dataset.id) ? "ia-step-ok" : "ia-step-error"}>
          {dataset.label}: {item.verified.includes(dataset.id) ? "نسخة سليمة" : "غير محفوظ"}</small>)}
      </div>)}</div>}
      <p className="ia-note">الفترة المخصصة التي تبدأ أو تنتهي وسط شهر تُحفظ لها نسخة الشهر كاملة. اعتماد تحليل تلك الأيام من Drive يتطلب نسخة مطابقة للأيام المختارة؛ تظهر النسخة الشهرية وحدها كتقرير جزئي.</p>
      <div className="ia-previous"><label>تقرير سابق محفوظ<select value={previousId} onChange={event => setPreviousId(event.target.value)}>
        <option value="">اختر تقريراً</option>{saved.map(item => <option key={item.id} value={item.id}>
          {item.branch_ids.join("، ")} · {item.period_from} — {item.period_to} · {item.status === "approved" ? "معتمد" : "مسودة"}
        </option>)}</select></label><button type="button" disabled={!previousId || busy} onClick={() => { void openSaved(previousId); setImportOpen(false); }}>فتح التقرير السابق</button></div>
      <p className="ia-note">فتح التقرير السابق يعرض نسخته وتاريخها؛ لا يعتبر استيراداً لبيانات اليوم.</p>
    </section>}
    <form className="ia-form ia-basic-form" onSubmit={extract}>
      <label>الفرع<select value={branch} onChange={event => setBranch(event.target.value)}>
        <option value="all">جميع الفروع المهيأة</option>{branches.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}</option>)}</select></label>
      <label>الفترة<select value={period} onChange={event => choosePeriod(event.target.value)}>
        <option value="3">آخر 3 أشهر</option><option value="6">آخر 6 أشهر</option>
        <option value="12">آخر سنة</option><option value="24">آخر سنتين</option><option value="custom">مخصصة</option></select></label>
      {period === "custom" && <><label>من<input type="date" value={from} max={to} onChange={event => setFrom(event.target.value)} required /></label>
      <label>إلى<input type="date" value={to} max={today()} onChange={event => {
        setTo(event.target.value); setPeriod("custom");
        const rate = fxByMonth.get(event.target.value.slice(0, 7)); if (rate) setCurrentDollar(rate);
      }} required /></label></>}
      <p className="ia-period-summary">الفترة: {from} — {to} · {periodMonths.length} أشهر تقويمية</p>
      <button type="submit" disabled={busy}>{busy ? "جارٍ استخراج التقرير…" : "استخراج التقرير وحفظ مسودة"}</button>
    </form>
    {busy && extractStage && <div className="ia-extract-status" role="status"><span className="ia-spinner" aria-hidden="true" />
      <strong>{extractStage}</strong><span>{elapsed} ثانية</span></div>}
    <details className="ia-advanced"><summary>إعدادات متقدمة</summary><div className="ia-form">
      <label>مصدر التقرير<select value={sourceMode} onChange={event => setSourceMode(event.target.value as "auto" | "live" | "drive")}>
        <option value="auto">الأشهر المحفوظة أولاً، ثم ERPNext عند النقص</option>
        <option value="live">تحديث مباشر من ERPNext، ثم Drive عند الانقطاع</option>
        <option value="drive">نسخ Google Drive فقط</option></select></label>
      <label>دولار وقت الشراء<input type="number" min="0.000001" step="0.000001" value={oldDollar} onChange={event => setOldDollar(Number(event.target.value))} required /></label>
      <label>الدولار الحالي<input type="number" min="0.000001" step="0.000001" value={currentDollar} onChange={event => setCurrentDollar(Number(event.target.value))} required /></label>
      <label>تحميل على التكلفة %<input type="number" min="0" max="500" step="0.01" value={loadingPercent} onChange={event => setLoadingPercent(Number(event.target.value))} required /></label>
      <label>حد بطء الحركة %<input type="number" min="0" max="100" step="0.01" value={slowPercent} onChange={event => setSlowPercent(Number(event.target.value))} required /></label>
      <label>تغطية التحويل المستهدفة بالأشهر<input type="number" min="0.1" max="24" step="0.1" value={targetCoverageMonths} onChange={event => setTargetCoverageMonths(Number(event.target.value))} required /></label>
    </div>
    <details className="ia-fx"><summary>أسعار الدولار حسب السنة والشهر</summary>
      <p>سعر الدولار بالدينار الليبي لكل شهر شراء. الصنف المستورد وحصة الدولار 100% هما الافتراض؛ راجع الحصة إذا شملت التكلفة مصاريف محلية. سعر الشهر لا يغيّر تكلفة ERPNext الدفترية.</p>
      <form onSubmit={saveFx}><label>الشهر<input type="month" value={fxMonth} max={today().slice(0, 7)} onChange={event => setFxMonth(event.target.value)} required /></label>
        <label>د.ل لكل دولار<input type="number" min="0.00001" max="1000" step="0.00001" value={fxRate}
          onChange={event => setFxRate(Number(event.target.value))} required /></label>
        <button type="submit" disabled={savingFx}>{savingFx ? "جارٍ الحفظ…" : "حفظ سعر الشهر"}</button></form>
      <div className="ia-month-grid">{periodMonths.map(month => <button type="button" key={month}
        onClick={() => { setFxMonth(month); setFxRate(fxByMonth.get(month) ?? currentDollar); }}>
        <strong>{month}</strong><span>{fxByMonth.has(month) ? `${money(fxByMonth.get(month))} د.ل / دولار` : "لم يُحدد سعر الشهر"}</span></button>)}</div>
    </details>
    <p className="ia-note">تكلفة الإحلال وفرقها تقديران إداريان مستقلان عن القيمة الدفترية. إذا تعذر تحديد شهر الدفعة يُستخدم سعر الشراء العام المبين أعلاه مع تنبيه لكل صنف. بطء الحركة = الخروج المؤهل ÷ الرصيد الحالي؛ مؤشر تشغيلي.</p>
    <details className="ia-upload"><summary>استيراد ملف Stock Balance من Excel عند تعذر الاتصال</summary>
      <p>يجب أن يحتوي الملف على الأعمدة الأصلية: item_code، stock_uom، bal_qty، bal_val، opening_qty، in_qty، out_qty. الاستيراد يحفظ مسودة ولا يثبت تواريخ البيع أو الركود.</p>
      <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => setUpload(event.target.files?.[0] ?? null)} />
      <button type="button" disabled={busy || !upload || branch === "all"} onClick={() => void uploadExcel()}>استيراد وحفظ مسودة</button>
    </details>
    </details>
    </>}
    {error && <p className="bi-error" role="alert">{error}</p>}{message && <p className="ia-message" role="status">{message}</p>}
    {report && <div id="analysis-report" className="ia-report"><>
      <section className="ia-source"><div><strong>{loaded?.status === "approved" ? "تقرير معتمد" : "مسودة"}</strong>
        <strong>{report.summary.partial ? "البيانات جزئية" : "بيانات المخزون مكتملة"}</strong>
        <span>الفترة {report.options.from} — {report.options.to} · الاستخراج {report.generatedAt.slice(0, 16).replace("T", " ")}</span></div>
        {report.sources.map(source => <div className="ia-source-card" key={source.branchId}><b>{source.branch}</b>
          <span>{source.source.kind === "live" ? "ERPNext مباشر" : source.source.kind === "drive" ? "نسخة Google Drive" : "Excel يدوي"} · بيانات حتى {source.source.asOf} · جُلبت {new Date(source.source.fetchedAt).toLocaleString("ar-LY", { timeZone: "Africa/Tripoli" })}</span>
          <span>الرصيد: {source.stockRows} صف · الحركات: {source.ledgerAvailable ? "متاحة" : "غير متاحة"} · المبيعات: {source.salesAvailable ? "متاحة" : "غير متاحة"}</span>
          {source.source.coverage && <small>اكتمال الأشهر: {source.source.coverage.completeMonths}/{source.source.coverage.totalMonths}
            {source.source.coverage.missing.length > 0 && ` · الناقص: ${source.source.coverage.missing.join("؛ ")}`}
            {source.source.coverage.continuityProblems.length > 0 && ` · فروقات اتصال الأرصدة: ${source.source.coverage.continuityProblems.length}`}</small>}
          {source.source.note && <small>{source.source.note}</small>}</div>)}
        {report.errors?.map(issue => <p className="bi-error" key={issue.branchId}>{issue.branchId}: {issue.message}</p>)}
        {report.summary.partial && <p className="bi-error">البيانات جزئية أو فيها فروقات؛ لا يمكن اعتماد التقرير حتى تُراجع وتُستخرج نسخة مكتملة.</p>}
      </section>
      <section className="ia-cards">
        <article><span>قيمة الرصيد الرسمي</span><strong>{money(report.summary.officialValue)}</strong><small>د.ل · مجموع قيمة صفوف ERPNext</small></article>
        <article><span>قيمة المخزون المؤهلة</span><strong>{money(report.summary.totalValue)}</strong><small>د.ل · مقام نسب التحليل</small></article>
        <article><span>دون خروج بالفترة</span><strong>{money(report.summary.noOutValue)}</strong><small>د.ل · بعد استبعاد التحويل الداخلي</small></article>
        <article><span>دون بيع في الفترة</span><strong>{money(report.summary.noSaleValue)}</strong><small>د.ل · توفره مؤكد</small></article>
        <article><span>راكد 180 يوماً فأكثر</span><strong>{money(report.summary.stagnantValue)}</strong><small>د.ل · ضمن المؤشرات المؤكدة</small></article>
        <article><span>نسبة الراكد المؤكد</span><strong>{report.summary.totalValue > 0 ? percent.format(report.summary.stagnantValue / report.summary.totalValue * 100) + "%" : "—"}</strong><small>من قيمة المخزون المؤهلة · لا تشمل بطيء الحركة</small></article>
        <article><span>بطيء الحركة</span><strong>{money(report.summary.slowValue)}</strong><small>د.ل · حد {percent.format(report.options.slowPercent)}%</small></article>
        <article><span>المستهدف للمعالجة</span><strong>{report.summary.targetPercent === null ? "—" : percent.format(report.summary.targetPercent) + "%"}</strong>
          <small>{money(report.summary.targetValue)} د.ل · {report.summary.targetCount} صنف</small></article>
        <article><span>أساس تكلفة الإحلال</span><strong>{report.summary.fxMonthlyCount ?? 0}</strong>
          <small>صنف بسعر شهر معلوم · {report.summary.fxEstimatedCount ?? 0} صنف بتقدير يحتاج مراجعة</small></article>
        <article><span>فرق تكلفة الإحلال التقديري</span><strong>{money(report.summary.replacementDifferenceValue)}</strong>
          <small>د.ل · مقارنة بالقيمة الدفترية للأرصدة المؤهلة، وليس ربحاً محاسبياً</small></article>
      </section>
      <div className="ia-actions"><label>عرض<select value={maxRows} onChange={event => setMaxRows(event.target.value)}>
        <option value="30">أهم 30</option><option value="50">أهم 50</option><option value="all">كل الأصناف</option></select></label>
        <label>التصنيف<select value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="targets">المستهدف للمعالجة</option><option value="all">الكل</option>
          {Object.entries(statusNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <button type="button" disabled={exporting} onClick={() => void exportExcel()}>{exporting ? "جارٍ التصدير…" : "تصدير Excel"}</button>
        <a className="ia-button" href={`/api/qararah365/inventory-analysis/pdf?id=${encodeURIComponent(loaded?.id ?? "")}`}>تصدير PDF</a>
        {canManage && <button type="button" disabled={busy || loaded?.status === "approved" || report.summary.partial} onClick={() => void approve()}>اعتماد التقرير</button>}
      </div>
      <p className="ia-note">الأرقام المحاسبية من ERPNext. «حد تغطية التكلفة» تقديري وقبل هامش الربح والمصاريف والضرائب. الأرصدة غير الصالحة مستبعدة من المؤشرات بقيمة {money(report.summary.excludedValue)} د.ل.</p>
      <div className="ia-table"><table><thead><tr><th>الأولوية / الصنف</th><th>الفرع والمستودعات</th><th>الرصيد</th><th>القيمة د.ل</th>
        <th>آخر بيع / خروج في الفترة</th><th>الركود</th><th>تكلفة التقييم</th><th>منشأ الصنف</th><th>تكلفة الإحلال</th><th>حد التغطية</th><th>سعر البيع</th><th>فرق السعر</th><th>تكلفة م²</th><th>التوصية</th></tr></thead>
        <tbody>{visible.map(item => <tr key={`${item.branchId}:${item.code}`}>
          <td><strong>{item.name}</strong><small>{item.code} · {item.group}</small><span className={`ia-status ${item.status}`}>{statusNames[item.status]}{item.noMovement ? " · دون حركة" : ""}</span></td>
          <td>{item.branch}<small>{item.warehouses.join("، ")}</small></td><td>{money(item.qty)} {item.unit}</td><td>{money(item.value)}</td>
          <td>{item.lastSale || "لم يثبت بيع"}<small>آخر خروج: {item.lastOut || "غير متاح"}</small></td>
          <td>خروج: {item.daysWithoutOut === null ? "غير مؤكد" : `${item.daysWithoutOut} يوم+`}
            <small>بيع: {item.daysWithoutSale === null ? "غير مؤكد" : `${item.daysWithoutSale} يوم+`}</small></td>
          <td>{money(item.unitCost)}</td><td><select aria-label={`منشأ ${item.name}`} value={item.origin}
            disabled={!canManage || savingItem === item.branchId + item.code}
            onChange={event => void setOrigin(item, event.target.value as ItemOrigin, event.target.value === "local" ? 0 : item.dollarShare)}>
            <option value="unknown">غير محدد</option><option value="imported">مستورد</option><option value="local">محلي</option></select>
            {item.origin === "imported" && <small>جزء الدولار %<input type="number" min="0" max="100" step="0.1"
              disabled={!canManage} defaultValue={item.dollarShare} aria-label={`نسبة الدولار للصنف ${item.name}`}
              onBlur={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= 0 && value <= 100 && value !== item.dollarShare)
                void setOrigin(item, "imported", value); }} /></small>}
            {item.origin === "imported" && <small>شهر الشراء<input type="month" disabled={!canManage} defaultValue={item.purchaseMonth || ""}
              aria-label={`شهر شراء الصنف ${item.name}`} onBlur={event => {
                const month = event.target.value || null;
                if (month !== (item.purchaseMonth ?? null))
                  void setOrigin(item, "imported", item.dollarShare, month);
              }} /></small>}</td>
          <td>{money(item.replacementCost)}<small>{item.purchaseMonth || "شهر غير محدد"} · دولار {money(item.fxRateUsed)}</small>
            <small>{item.fxNote}</small><small>فرق التكلفة: {money(item.costDifference)} د.ل للوحدة</small></td>
          <td>{money(item.suggestedFloor)}</td>
          <td>{money(item.currentSellingPrice)}<small>{item.sellingPriceList || ""}{item.sellingPriceNote ? ` · ${item.sellingPriceNote}` : ""}</small></td>
          <td>{money(item.priceGap)}</td><td>{money(item.costPerM2)}<small>{item.areaM2PerUnit ? `${money(item.areaM2PerUnit)} م² للوحدة` : "معامل مساحة غير متاح"}</small></td>
          <td>{item.recommendation}{item.issues.length > 0 && <small className="ia-issue">{item.issues.join("؛ ")}</small>}</td>
        </tr>)}</tbody></table></div>
      {comparison.length > 0 && <section className="ia-transfer"><h2>مقارنة الأصناف بين الفروع</h2>
        <p>أول 50 صنفاً حسب الكود من تحليل الفترة {report.options.from} إلى {report.options.to}. عدم ظهور صنف في فرع يعني أن بياناته غير متاحة هنا؛ لا يعني أن رصيده صفر. تحقق من تطابق المواصفات والوحدات بين الفروع.</p>
        <div className="ia-table"><table><thead><tr><th>كود الصنف</th>{report.sources.map(source => <th key={source.branchId}>{source.branch}</th>)}</tr></thead>
          <tbody>{comparison.slice(0, 50).map(row => <tr key={row.code}><td>{row.code}</td>{report.sources.map(source => {
            const item = row.branches.get(source.branchId);
            return <td key={source.branchId}>{item ? <><strong>{item.name}</strong><small>الرصيد: {money(item.qty)} {item.unit} · القيمة: {money(item.value)} د.ل</small>
              <small>صافي مبيعات الفترة: {money(item.netSold)} · آخر بيع: {item.lastSale || "غير متاح"}</small><small>{statusNames[item.status]}</small></> : "غير متاح"}</td>;
          })}</tr>)}</tbody></table></div></section>}
      {transfers.length > 0 && <section className="ia-transfer"><h2>فرص نقل للمراجعة</h2>
        <p>اقتراحات أولية مبنية على مبيعات الفترة المختارة والرصيد الفعلي، ولا تشمل الحجز أو الوارد. تحقق من المواصفات والكميات المتاحة وتكلفة النقل قبل القرار؛ لا يُنفذ تحويل آلي.</p>
        <div className="ia-table"><table><thead><tr><th>الصنف</th><th>من</th><th>إلى</th><th>كمية مقترحة</th><th>قيمة تقديرية</th></tr></thead>
          <tbody>{transfers.map((item, index) => <tr key={index}><td>{item.code}</td><td>{item.from}</td><td>{item.to}</td>
            <td>{money(item.qty)} {item.unit}</td><td>{money(item.value)} د.ل</td></tr>)}</tbody></table></div></section>}
    </></div>}
    <section className="ia-history"><h2>التقارير السابقة</h2><div className="ia-history-list">{saved.map(item =>
      <button type="button" key={item.id} onClick={() => void openSaved(item.id)} disabled={busy}>
        <strong>{item.branch_ids.map(id => branches.find(branch => branch.id === id)?.name || id).join("، ")}</strong>
        <span>{item.period_from} — {item.period_to}</span><small>{item.status === "approved" ? "معتمد" : "مسودة"} · {item.created_at.slice(0, 16).replace("T", " ")}</small>
      </button>)}</div></section>
  </main>;
}
