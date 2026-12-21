"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { CustomerGroupCollectionsReport } from "@/lib/erpnext-group-collections";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel,
  type CacheInfo } from "../ReportPresentation";

type Report = CustomerGroupCollectionsReport & { _cache?: CacheInfo };
type Branch = { id: string; name: string; configured: boolean };
const currentYear = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric" }).format(new Date()));
const key = (group: string, currency: string) => `${group}\u0000${currency}`;

export default function GroupCollectionsWorkspace({ branches }: { branches: Branch[] }) {
  const [branch, setBranch] = useState(branches.find(item => item.id === "enbaak" && item.configured)?.id ??
    branches.find(item => item.configured)?.id ?? branches[0]?.id ?? "enbaak");
  const [year, setYear] = useState(currentYear());
  const [refresh, setRefresh] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const active = report?.rows.find(row => key(row.group, row.currency) === selected) ?? null;
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  async function run(event: FormEvent) {
    event.preventDefault(); setBusy(true); setElapsed(0); setError(""); setReport(null); setSelected("");
    try {
      const query = new URLSearchParams({ branch, year: String(year), refresh: refresh ? "1" : "0" });
      const response = await fetch(`/api/qararah365/group-collections?${query}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "تعذر استخراج التقرير.");
      if (!Array.isArray(data.rows) || !Array.isArray(data.warnings)) throw new Error("استجابة التقرير غير مكتملة.");
      setReport(data); setSelected(data.rows.length ? key(data.rows[0].group, data.rows[0].currency) : "");
      setRefresh(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر استخراج التقرير."); }
    finally { setBusy(false); }
  }
  async function exportExcel() {
    if (!report) return;
    setExporting(true); setError("");
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      const summary = book.addWorksheet("ملخص المجموعات", { views: [{ rightToLeft: true }] });
      summary.addRow(["الفرع", report.branch, "السنة", report.year, "البيانات حتى", report.asOf,
        "المصدر", reportSourceLabel(report._cache)]);
      summary.addRow(["مجموعة العميل", "العملة", "دين أول السنة", "مقبوضات السنة من إيصالات القبض",
        "دين آخر تاريخ", "رصيد دائن آخر تاريخ"]);
      for (const row of report.rows) summary.addRow([row.group, row.currency, row.openingDebt,
        row.totalCashReceived ?? "غير متاح", row.closingDebt, row.closingCredit]);
      const months = book.addWorksheet("التحصيل الشهري", { views: [{ rightToLeft: true }] });
      months.addRow(["مجموعة العميل", "العملة", "الشهر", "حتى", "دين أول الشهر", "إيصالات قبض الشهر",
        "دين آخر الشهر", "فواتير جديدة", "المدفوع في كشف الذمم", "مرتجعات", "تسويات أخرى",
        "صافي رصيد البداية", "صافي رصيد النهاية", "رصيد دائن آخر الشهر"]);
      for (const row of report.rows) for (const month of row.months) months.addRow([row.group, row.currency,
        month.month, month.to, month.openingDebt, month.cashReceived ?? "غير متاح", month.closingDebt,
        month.invoiced, month.ledgerPaid, month.returned, month.otherChanges,
        month.openingNet, month.closingNet, month.closingCredit]);
      const notes = book.addWorksheet("ملاحظات المصدر", { views: [{ rightToLeft: true }] });
      notes.addRow(["المقبوضات من Payment Entry · Receive · Customer بعملة حساب العميل، وتشمل السلف وقد تختلف عن تخفيض الذمم."]);
      notes.addRow(["دين البداية والنهاية من Garrara Customer Ledger Summary؛ أرصدة العملاء الدائنة منفصلة."]);
      for (const warning of report.warnings) notes.addRow([warning]);
      for (const sheet of [summary, months, notes]) {
        sheet.columns.forEach(column => { column.width = 24; });
        sheet.getRow(sheet === summary ? 2 : 1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        sheet.getRow(sheet === summary ? 2 : 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      }
      const blob = new Blob([new Uint8Array(await book.xlsx.writeBuffer())],
        { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a"); link.href = url;
      link.download = `Qararah-Customer-Group-Collections-${report.branchId}-${report.year}.xlsx`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch { setError("تعذر تصدير Excel."); }
    finally { setExporting(false); }
  }
  return <main className="bi-page page-content group-collections" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p>
      <h1>مديونية وتحصيل مجموعات العملاء</h1>
      <p>لكل مجموعة: كم كان الدين، كم دخل من إيصالات قبض، وكم بقي بنهاية كل شهر.</p></header>
    <nav className="gc-links" aria-label="التقارير ذات الصلة"><a href="/qararah365/debts">متابعة المديونيات</a>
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
      <Freshness cache={report._cache} fetchedAt={report.fetchedAt} />
      <ReportBrief title="مديونية وتحصيل مجموعات العملاء"
        source={`${report.branch} · ${report.year} حتى ${report.asOf} · ${reportSourceLabel(report._cache)}`}
        date={report.fetchedAt} points={[
          `عدد المجموعات والعملات: ${reportNumber(report.rows.length)}.`,
          report.receiptsAvailable ? "التحصيل من إيصالات قبض العملاء المسجلة في ERPNext." : "إيصالات القبض غير متاحة؛ لا تُفسر الخانة الفارغة على أنها صفر.",
          "المديونية من كشف العملاء الرسمي، وتشمل فواتير قديمة وجديدة؛ الأرصدة الدائنة منفصلة.",
        ]} />
      <div className="bi-tools"><button type="button" onClick={() => void exportExcel()} disabled={exporting}>
        {exporting ? "جارٍ تجهيز Excel…" : "تصدير Excel"}</button><ReportPrintButtons /></div>
      {report.warnings.length > 0 && <section className="gc-warnings" aria-label="ملاحظات التقرير"><h2>ملاحظات البيانات</h2>
        <ul>{report.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></section>}
      <h2>خلاصة كل مجموعة</h2>
      <div className="bi-table report-responsive"><table><thead><tr><th>مجموعة العميل</th><th>العملة</th>
        <th>دين بداية السنة</th><th>إجمالي إيصالات القبض</th><th>الدين حتى {report.asOf}</th><th>رصيد دائن منفصل</th></tr></thead><tbody>
        {report.rows.map(row => <tr key={key(row.group, row.currency)} className={selected === key(row.group, row.currency) ? "gc-selected" : ""}>
          <td data-label="مجموعة العميل"><button type="button" className="gc-group-link"
            onClick={() => setSelected(key(row.group, row.currency))}>{row.group}</button></td>
          <td data-label="العملة">{row.currency}</td><td data-label="دين بداية السنة">{reportNumber(row.openingDebt)}</td>
          <td data-label="إجمالي إيصالات القبض">{row.totalCashReceived === null ? "غير متاح" : reportNumber(row.totalCashReceived)}</td>
          <td data-label="الدين الحالي">{reportNumber(row.closingDebt)}</td><td data-label="رصيد دائن">{reportNumber(row.closingCredit)}</td>
        </tr>)}</tbody></table></div>
      {active && <section className="gc-detail"><h2>{active.group} · {active.currency}</h2>
        <div className="bi-cards"><article><span>دين أول السنة</span><strong>{reportNumber(active.openingDebt)}</strong></article>
          <article><span>إيصالات القبض حتى {report.asOf}</span><strong>{active.totalCashReceived === null ? "غير متاح" : reportNumber(active.totalCashReceived)}</strong></article>
          <article><span>الدين المتبقي</span><strong>{reportNumber(active.closingDebt)}</strong></article></div>
        <h3>شهر بشهر</h3><div className="bi-table report-responsive"><table><thead><tr><th>الشهر</th><th>دين أول الشهر</th>
          <th>الفلوس المقبوضة</th><th>دين آخر الشهر</th></tr></thead><tbody>
          {active.months.map(month => <tr key={month.month}><td data-label="الشهر">{month.month}{month.to.slice(8) !== new Date(Date.UTC(Number(month.month.slice(0, 4)), Number(month.month.slice(5)), 0)).toISOString().slice(8) ? " · حتى " + month.to : ""}</td>
            <td data-label="دين أول الشهر">{reportNumber(month.openingDebt)}</td>
            <td data-label="الفلوس المقبوضة">{month.cashReceived === null ? "غير متاح" : reportNumber(month.cashReceived)}</td>
            <td data-label="دين آخر الشهر">{reportNumber(month.closingDebt)}</td></tr>)}
        </tbody></table></div>
        <details className="gc-accounting"><summary>تفسير تغير الدين والمطابقة المحاسبية</summary>
          <p>الفواتير والمرتجعات والتسويات تفسر لماذا قد يرتفع الدين رغم وجود قبض. «المدفوع في كشف الذمم» قد يختلف عن إيصالات القبض بسبب السلف أو طريقة تخصيصها.</p>
          <div className="bi-table report-responsive"><table><thead><tr><th>الشهر</th><th>فواتير جديدة</th>
            <th>المدفوع في كشف الذمم</th><th>مرتجعات</th><th>حركة أخرى</th><th>صافي ختامي</th><th>دائن منفصل</th></tr></thead><tbody>
            {active.months.map(month => <tr key={month.month}><td data-label="الشهر">{month.month}</td>
              <td data-label="فواتير جديدة">{reportNumber(month.invoiced)}</td>
              <td data-label="المدفوع في كشف الذمم">{reportNumber(month.ledgerPaid)}</td>
              <td data-label="مرتجعات">{reportNumber(month.returned)}</td>
              <td data-label="حركة أخرى">{reportNumber(month.otherChanges)}</td>
              <td data-label="صافي ختامي">{reportNumber(month.closingNet)}</td>
              <td data-label="دائن منفصل">{reportNumber(month.closingCredit)}</td></tr>)}
          </tbody></table></div></details></section>}
      <section className="gc-print-all" aria-label="تفاصيل كل مجموعات العملاء للطباعة">
        {report.rows.map(row => <article key={key(row.group, row.currency)}><h2>{row.group} · {row.currency}</h2>
          <div className="bi-table"><table><thead><tr><th>الشهر</th><th>دين أول الشهر</th><th>إيصالات القبض</th>
            <th>دين آخر الشهر</th></tr></thead><tbody>{row.months.map(month => <tr key={month.month}>
              <td>{month.month}</td><td>{reportNumber(month.openingDebt)}</td>
              <td>{month.cashReceived === null ? "غير متاح" : reportNumber(month.cashReceived)}</td>
              <td>{reportNumber(month.closingDebt)}</td></tr>)}</tbody></table></div></article>)}
      </section>
      <p className="gc-note">«الفلوس المقبوضة» تجمع إيصالات Payment Entry من نوع Receive لعملاء المجموعة بعملة حسابهم، وتشمل الدفعات المقدمة. البيع النقدي المسجل بفواتير POS أو قيود أخرى لا يدخل هذا الرقم ما لم يظهر بإيصال قبض مستقل؛ راجع الملاحظة قبل اعتماد إجمالي التحصيل.</p>
    </>}
  </main>;
}
