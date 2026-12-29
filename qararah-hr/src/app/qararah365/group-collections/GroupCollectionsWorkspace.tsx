"use client";

import { collectionSummary } from "@/lib/collection-summary";
import { flushSync } from "react-dom";
import { useEffect, useState, type FormEvent } from "react";
import { summarizeGroupReconciliation } from "@/lib/customer-group-reconciliation";
import type { CustomerGroupCollectionsReport } from "@/lib/erpnext-group-collections";
import { Freshness, ReportPrintButtons, reportNumber, reportSourceLabel,
  type CacheInfo } from "../ReportPresentation";

import CollectionsPrint, { CurrencyTotals } from "./CollectionsPrint";

type Report = CustomerGroupCollectionsReport & { _cache?: CacheInfo };
type Branch = { id: string; name: string; configured: boolean };
const currentYear = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric" }).format(new Date()));
const key = (group: string, currency: string) => `${group}\u0000${currency}`;

export default function GroupCollectionsWorkspace({ branches, byCustomer = false }: { branches: Branch[]; byCustomer?: boolean }) {
  const subject = byCustomer ? "الزبون" : "المجموعة";
  const sales = byCustomer ? "مشتريات مفوترة" : "مبيعات مفوترة";
  const [search, setSearch] = useState("");
  const [printing, setPrinting] = useState<"summary" | "full" | null>(null);
  useEffect(() => {
    // Build large customer sheets only for the requested export.
    const prepare = () => flushSync(() => setPrinting(document.body.dataset.qararahPrint === "full" ? "full" : "summary"));
    const clear = () => setPrinting(null);
    window.addEventListener("beforeprint", prepare);
    window.addEventListener("afterprint", clear);
    return () => {
      window.removeEventListener("beforeprint", prepare);
      window.removeEventListener("afterprint", clear);
    };
  }, []);
  const [branch, setBranch] = useState(branches.find(item => item.id === "enbaak" && item.configured)?.id ??
    branches.find(item => item.configured)?.id ?? branches[0]?.id ?? "enbaak");
  const [year, setYear] = useState(currentYear());
  const [refresh, setRefresh] = useState(false);
  const [source, setReport] = useState<Report | null>(null);
  const [allCustomers, setAllCustomers] = useState(false);
  const [minimum, setMinimum] = useState("1000");
  const management = byCustomer && !allCustomers;
  const valid = !management || /^\d+(\.\d{1,3})?$/.test(minimum) && Number.isFinite(Number(minimum));
  const totals = collectionSummary(valid ? source?.rows ?? [] : [], management ? Number(minimum) : null, search);
  const report = source && { ...source, rows: totals.rows };
  const canExport = totals.currencies.size > 0;
  const [selected, setSelected] = useState("");
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const active = report?.rows.find(row => key(row.customerCode ?? row.group, row.currency) === selected) ?? null;
  const simpleDifference = active?.totalCashReceived === null || !active ? null :
    active.months.at(-1)!.closingNet - (active.months[0].openingNet +
      active.totalInvoiced - active.totalCashReceived);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  async function run(event: FormEvent) {
    event.preventDefault(); setBusy(true); setElapsed(0); setError(""); setSearch(""); setReport(null); setSelected("");
    try {
      const query = new URLSearchParams({ branch, year: String(year), refresh: refresh ? "1" : "0" });
      if (byCustomer) query.set("view", "customers");
      const response = await fetch(`/api/qararah365/group-collections?${query}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "تعذر استخراج التقرير.");
      if (!Array.isArray(data.rows) || !Array.isArray(data.warnings)) throw new Error("استجابة التقرير غير مكتملة.");
      setReport(data); setSelected("");
      setRefresh(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر استخراج التقرير."); }
    finally { setBusy(false); }
  }
  async function exportExcel() {
    if (!report || !canExport) return;
    setExporting(true); setError("");
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      if (byCustomer) {
        const overview = book.addWorksheet("الإجماليات", { views: [{ rightToLeft: true }] });
        overview.addRow([management ? "تقرير الإدارة" : "جميع الزبائن", report.branch, report.asOf,
          totals.searched ? "نتائج البحث فقط" : ""]);
        overview.addRow(["عدد الزبائن", totals.count, "الحد بعملة الحساب", totals.minimum ?? "بدون حد"]);
        overview.addRow(["العملة", "المشتريات", "المقبوض", "دين النهاية", management ? "ديون دون الحد" : "صافي النهاية"]);
        for (const [currency, t] of totals.currencies)
          overview.addRow([currency, t.sales, t.received ?? "غير متاح", t.debt, management ? t.excluded : t.net]);
        overview.columns.forEach(column => { column.width = 24; });
        overview.getRow(3).font = { bold: true, color: { argb: "FFFFFFFF" } };
        overview.getRow(3).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      }
      const summary = book.addWorksheet(byCustomer ? "ملخص الزبائن" : "ملخص المجموعات", { views: [{ rightToLeft: true }] });
      summary.addRow(["الفرع", report.branch, "السنة", report.year, "البيانات حتى", report.asOf,
        "المصدر", reportSourceLabel(report._cache)]);
      summary.addRow([byCustomer ? "الزبون ورقمه" : "مجموعة العميل", "العملة", "دين أول السنة", sales + " خلال السنة",
        "إيصالات قبض السنة", "السداد في كشف المدينين", "المرتجعات", "حركات أخرى غير مصنفة (صافي)",
        "فرق السداد وإيصالات القبض", "إجمالي دين العملاء آخر تاريخ", "رصيد دائن لعملاء آخرين",
        "صافي رصيد البداية", "صافي رصيد النهاية", "فرق مطابقة الفترة", "ملاحظات"]);
      for (const row of report.rows) {
        const movement = summarizeGroupReconciliation(row.months);
        const line = summary.addRow([row.group, row.currency, row.openingDebt,
          movement.invoiced, movement.cashReceived ?? "غير متاح", movement.ledgerPaid, movement.returned,
          movement.otherChanges, movement.receiptDifference ?? "غير متاح", row.closingDebt, row.closingCredit,
          movement.openingNet, movement.closingNet, movement.continuityDifference, row.notes.join("\n")]);
        line.height = Math.min(120, Math.max(26, row.notes.length * 19));
      }
      const months = book.addWorksheet("التحصيل الشهري", { views: [{ rightToLeft: true }] });
      months.addRow([byCustomer ? "الزبون ورقمه" : "مجموعة العميل", "العملة", "الشهر", "حتى", "دين أول الشهر", sales, "إيصالات قبض الشهر",
        "فرق السداد وإيصالات القبض", "إجمالي دين العملاء آخر الشهر",
        "المدفوع في كشف الذمم", "مرتجعات", "حركات أخرى غير مصنفة (صافي)",
        "صافي رصيد البداية", "صافي رصيد النهاية المطابق لمجموع ERPNext", "رصيد دائن لعملاء آخرين", "ملاحظات"]);
      for (const row of report.rows) for (const month of row.months) {
        const line = months.addRow([row.group, row.currency,
          month.month, month.to, month.openingDebt, month.invoiced, month.cashReceived ?? "غير متاح",
          month.cashReceived === null ? "غير متاح" : month.ledgerPaid - month.cashReceived, month.closingDebt,
          month.ledgerPaid, month.returned, month.otherChanges,
          month.openingNet, month.closingNet, month.closingCredit, month.notes.join("\n")]);
        line.height = Math.min(120, Math.max(26, month.notes.length * 19));
      }
      const notes = book.addWorksheet("ملاحظات المصدر", { views: [{ rightToLeft: true }] });
      notes.addRow(["المقبوضات من Payment Entry · Receive · Customer بعملة حساب العميل، وتشمل السلف وقد تختلف عن تخفيض الذمم."]);
      notes.addRow(["صافي رصيد النهاية = صافي البداية + المبيعات - السداد في كشف المدينين - المرتجعات + الحركات الأخرى غير المصنفة. الحركات الأخرى ليست تصنيفًا لمستندات ولا يمكن تسميتها تخفيضًا دون مراجعة."]);
      notes.addRow(["فرق السداد وإيصالات القبض = السداد في كشف المدينين ناقص إيصالات القبض؛ قد يشمل دفعات مقدمة أو حركات أخرى ويتطلب مراجعة المستندات. فرق مطابقة الفترة قد يشير إلى اختلاف أرصدة الأشهر المتتالية."]);
      notes.addRow(["إجمالي الدين = مجموع أرصدة العملاء المدينة الموجبة. الرصيد الدائن لعملاء آخرين يُعرض منفصلًا. صافي الرصيد المطابق لمجموع ERPNext = إجمالي الدين ناقص الرصيد الدائن؛ لا يعني الصافي أن دين عميل سُدّد برصيد عميل آخر."]);
      for (const warning of report.warnings) notes.addRow([warning]);
      for (const sheet of [summary, months, notes]) {
        sheet.columns.forEach(column => { column.width = 24; });
        sheet.getRow(sheet === summary ? 2 : 1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        sheet.getRow(sheet === summary ? 2 : 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      }
      for (const [sheet, column] of [[summary, 15], [months, 16]] as const) {
        sheet.getColumn(column).width = 72;
        sheet.getColumn(column).alignment = { vertical: "top", wrapText: true };
      }
      const blob = new Blob([new Uint8Array(await book.xlsx.writeBuffer())],
        { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url;
      link.download = `Qararah-${byCustomer ? "Customer" : "Customer-Group"}-Collections-${report.branchId}-${report.year}.xlsx`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { setError("تعذر تصدير Excel."); }
    finally { setExporting(false); }
  }
  return <main className="bi-page page-content group-collections" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p>
      <h1>{byCustomer ? "كشف مديونية الزبائن السنوي" : "مديونية وتحصيل مجموعات العملاء"}</h1>
      <p>{byCustomer ? "دين أول السنة، مشتريات الزبون، إيصالات القبض، والدين المتبقي حتى تاريخ الكشف." : "قارن المبيعات بالمقبوضات وتابع الرصيد المتبقي لكل مجموعة."}</p></header>
    <nav className="gc-links" aria-label="التقارير ذات الصلة"><a href="/qararah365/debts">متابعة المديونيات</a>
      {byCustomer ? <a href="/qararah365/group-collections">مديونية وتحصيل مجموعات العملاء</a> :
        <a href="/qararah365/group-collections?view=customers">كشف مديونية الزبائن السنوي</a>}
      <a href="/qararah365">تحليل المبيعات</a></nav>
    <form className="bi-filters" onSubmit={run}>
      <label>الفرع<select value={branch} onChange={event => setBranch(event.target.value)} disabled={busy}>
        {branches.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}</option>)}</select></label>
      <label>السنة<input type="number" min="2020" max={currentYear()} value={year}
        onChange={event => setYear(Number(event.target.value))} required /></label>
      <label><span><input type="checkbox" checked={refresh} onChange={event => setRefresh(event.target.checked)} /> تحديث مباشر</span></label>
      <button disabled={busy}>{busy ? "جارٍ قراءة الأشهر وإيصالات القبض…" : "استخراج التقرير"}</button>
    </form>
    {error && <p className="bi-error" role="alert">{error}</p>}
    {busy && <p className="gc-note" role="status">جارٍ جلب كشف العملاء وإيصالات القبض للأشهر المختارة… {elapsed} ثانية</p>}
    {!report && !busy && !error && <p className="bi-empty">اختر الفرع والسنة ثم استخرج التقرير.</p>}
    {report && <>
      {printing && valid && <CollectionsPrint totals={totals} report={report} byCustomer={byCustomer} full={printing === "full"} />}
      {byCustomer && <div className="gc-strip gc-search">
        <label>الحد الأدنى للمديونية <input type="number" min="0" step="0.001" value={minimum}
          disabled={allCustomers} aria-invalid={!valid} onChange={event => { setMinimum(event.target.value); setSelected(""); }} /></label>
        <button type="button" onClick={() => { setAllCustomers(!allCustomers); setSearch(""); setSelected(""); }}>
          {allCustomers ? "العودة لتقرير الإدارة" : "عرض جميع الزبائن"}</button>
        <label>البحث عن زبون <input type="search" value={search} placeholder="الاسم أو رقم الزبون"
          onChange={event => { setSearch(event.target.value); setSelected(""); }} /></label>
        <span role="status">عدد الحسابات المطابقة {report.rows.length} · الإجماليات والتصدير للنتائج المطابقة فقط</span>
      </div>}
      {!valid && <p className="bi-error" role="alert">أدخل حدًا غير سالب حتى ثلاث منازل عشرية.</p>}
      {byCustomer && !report.receiptsAvailable && <p className="bi-error">تعذر جلب إيصالات القبض. المبالغ غير المتاحة لا تعني أن الزبون لم يدفع.</p>}
      <div className="gc-strip">
        <div><strong>{report.branch} · {report.year}</strong> حتى <bdi>{report.asOf}</bdi>
          <Freshness cache={report._cache} fetchedAt={report.fetchedAt} /></div>
      <div className="bi-tools"><button type="button" onClick={() => void exportExcel()} disabled={exporting || !canExport}>
        {exporting ? "جارٍ تجهيز Excel…" : "تصدير Excel"}</button><ReportPrintButtons disabled={!canExport} /></div>
      </div>
      {valid && <CurrencyTotals totals={totals} byCustomer={byCustomer} />}
      <div className="gc-strip">
        <p className="gc-guide">{report.rows.length ? `اضغط على ${subject} لعرض حركة الأشهر.` : "لا توجد نتائج مطابقة."}</p>
        <label><input type="checkbox" checked={details} onChange={event => setDetails(event.target.checked)} /> التفاصيل المحاسبية والملاحظات</label>
      </div>
      <div hidden={!report.rows.length} className={details ? "bi-table gc-table" : "bi-table gc-table gc-compact"}><table><thead><tr><th>{subject} أو الشهر</th>
        <th>دين البداية</th><th>{sales}</th><th>إيصالات قبض</th>
        <th>دين النهاية والصافي</th><th>السداد في كشف المدينين</th><th>المرتجعات</th><th>حركات أخرى غير مصنفة</th>
        <th>فرق السداد والقبض</th>
        <th>ملاحظات</th></tr></thead>
        {report.rows.map(row => { const rowKey = key(row.customerCode ?? row.group, row.currency); const movement = summarizeGroupReconciliation(row.months); return <tbody key={rowKey}>
          <tr className="gc-year-row"><td data-label={subject + " أو الشهر"}><button type="button" className="gc-group-link"
            aria-expanded={selected === rowKey} onClick={() => setSelected(selected === rowKey ? "" : rowKey)}>
            {row.group} · {row.currency} <span aria-hidden="true">{selected === rowKey ? "▴" : "▾"}</span></button>
            <small>السنة {report.year}{report.asOf.endsWith("12-31") ? "" : ` حتى ${report.asOf}`}</small></td>
            <td data-label="دين البداية">{reportNumber(row.openingDebt)}{row.openingCredit > 0 && <><small>رصيد دائن: {reportNumber(row.openingCredit)}</small><small>صافي البداية: {reportNumber(movement.openingNet)}</small></>}</td>
            <td data-label={sales}>{reportNumber(row.totalInvoiced)}</td>
            <td data-label="إيصالات قبض">{row.totalCashReceived === null ? "غير متاح" : reportNumber(row.totalCashReceived)}</td>
            <td data-label="دين النهاية والصافي">{reportNumber(row.closingDebt)}{row.closingCredit > 0 && <>
              <small>رصيد دائن: {reportNumber(row.closingCredit)}</small>
              <small>الصافي المطابق لـERPNext: {reportNumber(row.closingDebt - row.closingCredit)}</small></>}</td>
            <td data-label="السداد في كشف المدينين">{reportNumber(movement.ledgerPaid)}</td>
            <td data-label="المرتجعات">{reportNumber(movement.returned)}</td>
            <td data-label="حركات أخرى غير مصنفة">{reportNumber(movement.otherChanges)}</td>
            <td data-label="فرق السداد والقبض">{movement.receiptDifference === null ? "غير متاح" : reportNumber(movement.receiptDifference)}</td>
            <td data-label="ملاحظات" className="gc-explanation">{Math.abs(movement.continuityDifference) > 0.01 && <span>فرق مطابقة الفترة {reportNumber(movement.continuityDifference)}؛ راجع أرصدة الأشهر.</span>}{row.notes.map((note, index) => <span key={index}>{note}</span>)}</td></tr>
          {selected === rowKey && row.months.map(month => <tr key={month.month} className="gc-month-row gc-month-visible">
            <td data-label="الشهر">{month.month}{month.to.slice(8) !== new Date(Date.UTC(Number(month.month.slice(0, 4)), Number(month.month.slice(5)), 0)).toISOString().slice(8, 10) ? ` · حتى ${month.to}` : ""}</td>
            <td data-label="دين البداية">{reportNumber(month.openingDebt)}{month.openingCredit > 0 && <><small>رصيد دائن: {reportNumber(month.openingCredit)}</small><small>صافي البداية: {reportNumber(month.openingNet)}</small></>}</td>
            <td data-label={sales}>{reportNumber(month.invoiced)}</td>
            <td data-label="إيصالات قبض">{month.cashReceived === null ? "غير متاح" : reportNumber(month.cashReceived)}</td>
            <td data-label="دين النهاية والصافي">{reportNumber(month.closingDebt)}{month.closingCredit > 0 && <>
              <small>رصيد دائن: {reportNumber(month.closingCredit)}</small>
              <small>الصافي المطابق لـERPNext: {reportNumber(month.closingNet)}</small></>}</td>
            <td data-label="السداد في كشف المدينين">{reportNumber(month.ledgerPaid)}</td>
            <td data-label="المرتجعات">{reportNumber(month.returned)}</td>
            <td data-label="حركات أخرى غير مصنفة">{reportNumber(month.otherChanges)}</td>
            <td data-label="فرق السداد والقبض">{month.cashReceived === null ? "غير متاح" : reportNumber(month.ledgerPaid - month.cashReceived)}</td>
            <td data-label="ملاحظات" className="gc-explanation">{month.notes.map((note, index) => <span key={index}>{note}</span>)}</td></tr>)}
        </tbody>; })}</table></div>
      <p className="gc-note">{byCustomer ? "المشتريات هي الفواتير المسجلة على الزبون. المقبوض من إيصالات القبض المعتمدة وقد يشمل دفعات مقدمة. دين النهاية من كشف ERPNext ويشمل أثر المرتجعات والتسويات. يظهر الرصيد الدائن منفصلًا." :
        "دين النهاية هو مجموع أرصدة العملاء المدينة من ERPNext. عند وجود رصيد دائن لعميل آخر، نعرض صافي المجموعة المطابق لمجموع كشف ERPNext منفصلًا؛ لا يعني ذلك تسوية دين عميل برصيد آخر. صافي النهاية = صافي البداية + المبيعات − السداد في كشف المدينين − المرتجعات + الحركات الأخرى غير المصنفة. فرق السداد والقبض للمقارنة فقط ولا يُطرح مرة ثانية. الحركات غير المصنفة موجبة إذا زادت صافي الدين وسالبة إذا خفضته؛ تحتاج مراجعة مستنداتها لتحديد نوعها. الأرقام بعملة حساب العملاء؛ لا نجمع عملات مختلفة."}</p>
      {((simpleDifference !== null && Math.abs(simpleDifference) > 0.01) || report.warnings.length > 0) &&
        <details className="gc-notes"><summary>ملاحظات للمحاسب عند الحاجة</summary>
          {active && simpleDifference !== null && Math.abs(simpleDifference) > 0.01 &&
            <p>{active.group}: صافي الرصيد يختلف عن الحساب المبسط بمقدار {reportNumber(Math.abs(simpleDifference))} {active.currency}. راجع المرتجعات والتسويات والدفعات المقدمة؛ هذا الفرق وحده لا يعني وجود خطأ.</p>}
          {report.warnings.length > 0 && <ul>{report.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
        </details>}
    </>}
  </main>;
}
