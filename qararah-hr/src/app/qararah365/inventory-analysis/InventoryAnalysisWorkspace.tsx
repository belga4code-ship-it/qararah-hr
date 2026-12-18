"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Image from "next/image";
import type { InventoryAnalysis, InventoryItemResult, InventoryStatus, ItemOrigin } from "@/lib/inventory-analysis";

type Branch = { id: string; name: string; configured: boolean };
type Saved = { id: string; created_at: string; branch_ids: string[]; period_from: string; period_to: string;
  status: "draft" | "approved"; approved_at: string | null };
type Loaded = { id: string; status: "draft" | "approved"; report: InventoryAnalysis; approved_at?: string | null };
const statusNames: Record<InventoryStatus, string> = { severe: "ركود شديد", stagnant: "راكد", no_sale: "دون بيع بالفترة",
  slow: "بطيء الحركة", recent: "حديث التوفر", active: "نشط", unconfirmed: "غير مؤكد", none: "دون رصيد موجب" };
const number = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
function monthsBefore(date: string, months: number) {
  const end = new Date(date + "T12:00:00Z");
  end.setUTCMonth(end.getUTCMonth() - months);
  return end.toISOString().slice(0, 10);
}
function money(value: number | null) { return value === null ? "—" : number.format(value); }
function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export default function InventoryAnalysisWorkspace({ branches }: { branches: Branch[] }) {
  const first = branches.find(branch => branch.id === "enbaak" && branch.configured)?.id ??
    branches.find(branch => branch.configured)?.id ?? branches[0]?.id ?? "enbaak";
  const [branch, setBranch] = useState(first);
  const [period, setPeriod] = useState("6");
  const [from, setFrom] = useState(monthsBefore(today(), 6));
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
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const report = loaded?.report;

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
  function choosePeriod(value: string) {
    setPeriod(value);
    if (value !== "custom") { const end = today(); setTo(end); setFrom(monthsBefore(end, Number(value))); }
  }
  async function extract(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const configured = branches.filter(item => item.configured).map(item => item.id);
      const response = await fetch("/api/qararah365/inventory-analysis", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          branches: branch === "all" ? configured : [branch], from, to, oldDollar,
          currentDollar, loadingPercent, slowPercent, targetCoverageMonths,
        }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر استخراج التقرير.");
      setLoaded(body); await refreshSaved();
      setMessage(body.report.summary.partial ? "تم حفظ تقرير مسودة جزئي؛ راجع حالة المصادر والبيانات قبل الاعتماد." :
        "تم استخراج التقرير وحفظه كمسودة قابلة للمراجعة.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر استخراج التقرير."); }
    finally { setBusy(false); }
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
  async function setOrigin(item: InventoryItemResult, origin: ItemOrigin, dollarShare: number) {
    setSavingItem(item.branchId + item.code); setError("");
    try {
      const response = await fetch("/api/qararah365/inventory-analysis/settings", { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          branch: item.branchId, item: item.code, origin, dollarShare,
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
      sheet.addRow(["المصدر", ...report.sources.map(source => `${source.branch}: ${source.source.kind} (${source.source.asOf})`)]);
      sheet.addRow([]);
      sheet.addRow(["الفرع", "الكود", "الصنف", "المجموعة", "المستودعات", "الوحدة", "الافتتاحي", "الداخل", "الخارج",
        "الرصيد", "القيمة د.ل", "تكلفة التقييم للوحدة", "صافي بيع الفترة", "آخر بيع", "آخر خروج مؤهل",
        "مدة دون بيع بالأيام", "مدة دون خروج بالأيام", "خروج مؤهل بالفترة", "التصنيف", "منشأ الصنف", "نسبة الدولار %", "تكلفة إحلال تقديرية", "حد تغطية التكلفة",
        "قيمة الإحلال", "سعر البيع الحالي بوحدة المخزون", "قائمة الأسعار", "فرق السعر عن الإحلال",
        "مساحة وحدة المخزون م²", "تكلفة التقييم للمتر المربع", "التوصية", "ملاحظات البيانات"]);
      for (const item of report.items) sheet.addRow([item.branch, item.code, item.name, item.group, item.warehouses.join("، "),
        item.unit, item.openingQty, item.inQty, item.outQty, item.qty, item.value, item.unitCost,
        item.netSold, item.lastSale, item.lastOut, item.daysWithoutSale, item.daysWithoutOut,
        item.qualifiedOutQty, statusNames[item.status], item.origin,
        item.dollarShare, item.replacementCost, item.suggestedFloor, item.replacementValue,
        item.currentSellingPrice, item.sellingPriceList, item.priceGap, item.areaM2PerUnit, item.costPerM2,
        item.recommendation, item.issues.join("؛ ")]);
      sheet.columns.forEach(column => { column.width = 20; });
      sheet.getRow(6).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(6).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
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
  const transfers = useMemo(() => {
    if (!report || report.summary.partial || report.sources.length < 2) return [];
    const months = Math.max(1, (Date.parse(report.options.to) - Date.parse(report.options.from)) / (30.44 * 86400000));
    const suggestions: { code: string; from: string; to: string; qty: number; unit: string }[] = [];
    for (const source of report.items.filter(item => ["severe", "stagnant", "slow"].includes(item.status) && item.qty > 0)) {
      for (const target of report.items.filter(item => item.code === source.code && item.branchId !== source.branchId &&
        item.unit === source.unit && item.netSold !== null && item.netSold > 0 && item.qty >= 0)) {
        const needed = Math.max(0, target.netSold! / months * report.options.targetCoverageMonths - target.qty);
        if (needed > 0) suggestions.push({ code: source.code, from: source.branch, to: target.branch,
          qty: Math.min(source.qty, needed), unit: source.unit });
      }
    }
    return suggestions.sort((a, b) => b.qty - a.qty).slice(0, 30);
  }, [report]);

  return <main className="bi-page page-content inventory-analysis" dir="rtl">
    <header className="ia-hero"><div><p className="bi-eyebrow">قرارة 365 — إدارة المخزون</p>
      <h1>تحليل المخزون والتوصيات</h1><p>تحليل الرصيد الرسمي وصافي المبيعات، مع بيان مصدر البيانات وحدود التأكد قبل أي قرار.</p></div>
      <Image src="/qararah-mark.jpeg" alt="شعار قرارة" width={68} height={68} /></header>
    <form className="ia-form" onSubmit={extract}>
      <label>الفرع<select value={branch} onChange={event => setBranch(event.target.value)}>
        <option value="all">جميع الفروع المهيأة</option>{branches.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}</option>)}</select></label>
      <label>الفترة<select value={period} onChange={event => choosePeriod(event.target.value)}>
        <option value="3">آخر 3 أشهر</option><option value="6">آخر 6 أشهر</option>
        <option value="12">آخر سنة</option><option value="24">آخر سنتين</option><option value="custom">مخصصة</option></select></label>
      <label>من<input type="date" value={from} max={to} onChange={event => { setFrom(event.target.value); setPeriod("custom"); }} required /></label>
      <label>إلى<input type="date" value={to} max={today()} onChange={event => { setTo(event.target.value); setPeriod("custom"); }} required /></label>
      <label>دولار وقت الشراء<input type="number" min="0.000001" step="0.000001" value={oldDollar} onChange={event => setOldDollar(Number(event.target.value))} required /></label>
      <label>الدولار الحالي<input type="number" min="0.000001" step="0.000001" value={currentDollar} onChange={event => setCurrentDollar(Number(event.target.value))} required /></label>
      <label>تحميل على التكلفة %<input type="number" min="0" max="500" step="0.01" value={loadingPercent} onChange={event => setLoadingPercent(Number(event.target.value))} required /></label>
      <label>حد بطء الحركة %<input type="number" min="0" max="100" step="0.01" value={slowPercent} onChange={event => setSlowPercent(Number(event.target.value))} required /></label>
      <label>تغطية التحويل المستهدفة بالأشهر<input type="number" min="0.1" max="24" step="0.1" value={targetCoverageMonths} onChange={event => setTargetCoverageMonths(Number(event.target.value))} required /></label>
      <button type="submit" disabled={busy}>{busy ? "جارٍ قراءة ERPNext وحساب التقرير…" : "استخراج التقرير وحفظ مسودة"}</button>
    </form>
    <p className="ia-note">تكلفة الإحلال تقدير إداري مستقل عن القيمة الدفترية. تُطبّق زيادة الدولار فقط بعد تحديد منشأ الصنف ونسبة الجزء المرتبط بالدولار. بطء الحركة = الخروج المؤهل ÷ الرصيد الحالي؛ وهو مؤشر تشغيلي وليس معدل دوران محاسبياً.</p>
    <details className="ia-upload"><summary>استيراد ملف Stock Balance من Excel عند تعذر الاتصال</summary>
      <p>يجب أن يحتوي الملف على الأعمدة الأصلية: item_code، stock_uom، bal_qty، bal_val، opening_qty، in_qty، out_qty. الاستيراد يحفظ مسودة ولا يثبت تواريخ البيع أو الركود.</p>
      <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => setUpload(event.target.files?.[0] ?? null)} />
      <button type="button" disabled={busy || !upload || branch === "all"} onClick={() => void uploadExcel()}>استيراد وحفظ مسودة</button>
    </details>
    {error && <p className="bi-error" role="alert">{error}</p>}{message && <p className="ia-message" role="status">{message}</p>}
    {report && <>
      <section className="ia-source"><div><strong>{loaded?.status === "approved" ? "تقرير معتمد" : "مسودة"}</strong>
        <span>الفترة {report.options.from} — {report.options.to} · الاستخراج {report.generatedAt.slice(0, 16).replace("T", " ")}</span></div>
        {report.sources.map(source => <p key={source.branchId}><b>{source.branch}</b> · {source.source.kind === "live" ? "ERPNext مباشر" : source.source.kind === "drive" ? "نسخة Google Drive" : "Excel يدوي"} · بتاريخ {source.source.asOf} · {source.stockRows} صف
          {source.source.note && <small> · {source.source.note}</small>}</p>)}
        {report.errors?.map(issue => <p className="bi-error" key={issue.branchId}>{issue.branchId}: {issue.message}</p>)}
        {report.summary.partial && <p className="bi-error">البيانات جزئية أو فيها فروقات؛ لا يمكن اعتماد التقرير حتى تُراجع وتُستخرج نسخة مكتملة.</p>}
      </section>
      <section className="ia-cards">
        <article><span>قيمة الرصيد الرسمي</span><strong>{money(report.summary.officialValue)}</strong><small>د.ل · مجموع قيمة صفوف ERPNext</small></article>
        <article><span>قيمة المخزون المؤهلة</span><strong>{money(report.summary.totalValue)}</strong><small>د.ل · مقام نسب التحليل</small></article>
        <article><span>دون خروج بالفترة</span><strong>{money(report.summary.noOutValue)}</strong><small>د.ل · بعد استبعاد التحويل الداخلي</small></article>
        <article><span>دون بيع في الفترة</span><strong>{money(report.summary.noSaleValue)}</strong><small>د.ل · توفره مؤكد</small></article>
        <article><span>راكد 180 يوماً فأكثر</span><strong>{money(report.summary.stagnantValue)}</strong><small>د.ل · ضمن المؤشرات المؤكدة</small></article>
        <article><span>بطيء الحركة</span><strong>{money(report.summary.slowValue)}</strong><small>د.ل · حد {percent.format(report.options.slowPercent)}%</small></article>
        <article><span>المستهدف للمعالجة</span><strong>{report.summary.targetPercent === null ? "—" : percent.format(report.summary.targetPercent) + "%"}</strong>
          <small>{money(report.summary.targetValue)} د.ل · {report.summary.targetCount} صنف</small></article>
      </section>
      <div className="ia-actions"><label>عرض<select value={maxRows} onChange={event => setMaxRows(event.target.value)}>
        <option value="30">أهم 30</option><option value="50">أهم 50</option><option value="all">كل الأصناف</option></select></label>
        <label>التصنيف<select value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="targets">المستهدف للمعالجة</option><option value="all">الكل</option>
          {Object.entries(statusNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <button type="button" disabled={exporting} onClick={() => void exportExcel()}>{exporting ? "جارٍ التصدير…" : "تصدير Excel"}</button>
        <a className="ia-button" href={`/api/qararah365/inventory-analysis/pdf?id=${encodeURIComponent(loaded?.id ?? "")}`}>تصدير PDF</a>
        <button type="button" disabled={busy || loaded?.status === "approved" || report.summary.partial} onClick={() => void approve()}>اعتماد التقرير</button>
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
            disabled={savingItem === item.branchId + item.code}
            onChange={event => void setOrigin(item, event.target.value as ItemOrigin, event.target.value === "local" ? 0 : item.dollarShare)}>
            <option value="unknown">غير محدد</option><option value="imported">مستورد</option><option value="local">محلي</option></select>
            {item.origin === "imported" && <small>جزء الدولار %<input type="number" min="0" max="100" step="0.1"
              defaultValue={item.dollarShare} aria-label={`نسبة الدولار للصنف ${item.name}`}
              onBlur={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= 0 && value <= 100 && value !== item.dollarShare)
                void setOrigin(item, "imported", value); }} /></small>}</td>
          <td>{money(item.replacementCost)}</td><td>{money(item.suggestedFloor)}</td>
          <td>{money(item.currentSellingPrice)}<small>{item.sellingPriceList || ""}{item.sellingPriceNote ? ` · ${item.sellingPriceNote}` : ""}</small></td>
          <td>{money(item.priceGap)}</td><td>{money(item.costPerM2)}<small>{item.areaM2PerUnit ? `${money(item.areaM2PerUnit)} م² للوحدة` : "معامل مساحة غير متاح"}</small></td>
          <td>{item.recommendation}{item.issues.length > 0 && <small className="ia-issue">{item.issues.join("؛ ")}</small>}</td>
        </tr>)}</tbody></table></div>
      {transfers.length > 0 && <section className="ia-transfer"><h2>فرص نقل للمراجعة</h2>
        <p>اقتراحات فقط بعد مقارنة صافي البيع والرصيد بين الفروع. راجع تكلفة النقل والمخزون المحجوز قبل أي تحويل.</p>
        <div className="ia-table"><table><thead><tr><th>الصنف</th><th>من</th><th>إلى</th><th>كمية مقترحة</th></tr></thead>
          <tbody>{transfers.map((item, index) => <tr key={index}><td>{item.code}</td><td>{item.from}</td><td>{item.to}</td>
            <td>{money(item.qty)} {item.unit}</td></tr>)}</tbody></table></div></section>}
    </>}
    <section className="ia-history"><h2>التقارير السابقة</h2><div className="ia-history-list">{saved.map(item =>
      <button type="button" key={item.id} onClick={() => void openSaved(item.id)} disabled={busy}>
        <strong>{item.branch_ids.map(id => branches.find(branch => branch.id === id)?.name || id).join("، ")}</strong>
        <span>{item.period_from} — {item.period_to}</span><small>{item.status === "approved" ? "معتمد" : "مسودة"} · {item.created_at.slice(0, 16).replace("T", " ")}</small>
      </button>)}</div></section>
  </main>;
}
