"use client";

import { useRef, useState, type FormEvent } from "react";
import type { SalesReport } from "@/lib/erpnext-sales";
import type { DebtReport } from "@/lib/erpnext-debts";
import { rankCustomerGroupSales, summarizeCustomerGroupDebts, type CustomerGroupDebt } from "@/lib/customer-group-sales";
import { itemCategory, rankingNames, selectSalesRows, salesSections, type Ranking } from "@/lib/sales-analysis";
import SalesInsights from "./SalesInsights";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel, type CacheInfo } from "./ReportPresentation";

const groups = [["Item Group", "مجموعة الصنف"], ["Item", "الصنف"], ["Customer Group", "مجموعة العميل"], ["Customer", "العميل"]];
const number = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Tripoli", year: "numeric",
  month: "2-digit", day: "2-digit" }).format(new Date());

export default function SalesWorkspace({ connections }: { connections: { id: string; name: string; company: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(connections[0].id);
  const connection = connections.find(item => item.id === branch)!;
  const year = new Date().getFullYear();
  const [report, setReport] = useState<(SalesReport & { _cache?: CacheInfo }) | null>(null);
  const [debts, setDebts] = useState<(DebtReport & { _cache?: CacheInfo }) | null>(null);
  const [debtBusy, setDebtBusy] = useState(false);
  const [debtError, setDebtError] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const requestId = useRef(0);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ranking, setRanking] = useState<Ranking>("all");
  const [excludeSmall, setExcludeSmall] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [category, setCategory] = useState("الكل");
  const formRef = useRef<HTMLFormElement>(null);
  const [savedMessage, setSavedMessage] = useState("");
  const rows = report ? selectSalesRows(report, ranking, excludeSmall, category).filter(row =>
    category === "الكل" || report.filters.group !== "Item" || itemCategory(row) === category) : [];
  const sections = report ? salesSections(report, rows) : [];
  const customerGroupSales = report?.filters.group === "Customer Group" && report.filters.measure === "Value"
    ? rankCustomerGroupSales(report.rows) : [];
  const groupDebts = debts ? summarizeCustomerGroupDebts(debts.rows, debts.customerCredits, debts.agingAvailable) :
    new Map<string, CustomerGroupDebt[]>();
  const customerGroupRows = [...customerGroupSales, ...[...groupDebts.keys()]
    .filter(name => !customerGroupSales.some(group => group.name === name))
    .map(name => ({ name, depth: 0, directSales: 0, salesWithChildren: 0, hasChildren: false }))]
    .sort((a, b) => b.directSales - a.directSales || b.salesWithChildren - a.salesWithChildren ||
      a.name.localeCompare(b.name, "ar"));
  function saveFilters() {
    if (!formRef.current) return;
    const values = Object.fromEntries(new FormData(formRef.current));
    localStorage.setItem("qararah365-filters", JSON.stringify(values));
    setSavedMessage("تم حفظ الفلاتر على هذا الجهاز.");
  }
  function loadFilters() {
    try {
      const values = JSON.parse(localStorage.getItem("qararah365-filters") || "null");
      if (!values || !formRef.current) { setSavedMessage("لا توجد فلاتر محفوظة."); return; }
      for (const [key, value] of Object.entries(values)) {
        const field = formRef.current.elements.namedItem(key);
        if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.value = String(value);
      }
      if (connections.some(item => item.id === values.branch)) setBranch(values.branch);
      requestId.current++; setReport(null); setDebts(null); setDebtError(""); setSelectedGroup(null);
      setSavedMessage("تم تحميل الفلاتر المحفوظة.");
    } catch { setSavedMessage("تعذر تحميل الفلاتر."); }
  }
  async function exportExcel() {
    if (!report) return;
    setExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const book = new ExcelJS.Workbook();
      if (report.filters.group === "Customer Group" && report.filters.measure === "Value") {
        const sheet = book.addWorksheet("المجموعات والمديونية", { views: [{ rightToLeft: true }] });
        sheet.addRow(["مجموعة العميل", "مبيعات المجموعة مباشرة · عملة الشركة", "مديونية المجموعة مباشرة",
          "المتأخر", "رصيد دائن منفصل", "عملة الدين", "تاريخ الدين"]);
        for (const group of customerGroupRows) {
          const balances = groupDebts.get(group.name) || [];
          if (!balances.length) sheet.addRow([group.name, group.directSales, debts ? 0 : "غير متاح",
            debts?.agingAvailable ? 0 : "غير متاح", debts ? 0 : "غير متاح", "", debts?.date || ""]);
          else balances.forEach((balance, index) => sheet.addRow([group.name, index === 0 ? group.directSales : "",
            balance.balance, balance.overdue ?? "غير متاح", balance.credits, balance.currency, debts?.date || ""]));
        }
        sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
        sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
        sheet.columns.forEach(column => { column.width = 25; });
      }
      for (const section of sections) {
        const sheet = book.addWorksheet(section.name.replace(/[\\/*?:\[\]]/g, " ").slice(0, 31), { views: [{ rightToLeft: true }] });
        sheet.addRow(report.columns.map(column => column.label));
        for (const row of section.rows) sheet.addRow(report.columns.map(column => row[column.fieldname] ?? ""));
        sheet.getRow(1).font = { bold: true, size: 12, color: { argb: "FFFFFFFF" } };
        sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
        sheet.columns.forEach((column, index) => { column.width = index === 0 ? 38 : 18; });
        sheet.views = [{ state: "frozen", ySplit: 1, rightToLeft: true }];
      }
      const buffer = await book.xlsx.writeBuffer();
      const blob = new Blob([new Uint8Array(buffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = "Qararah-Sales.xlsx"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel. حاول مجدداً."); }
    finally { setExporting(false); }
  }
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const currentRequest = ++requestId.current;
    setBusy(true); setError(""); setReport(null); setDebts(null); setDebtError(""); setSelectedGroup(null);
    const form = new FormData(event.currentTarget);
    const query = new URLSearchParams();
    for (const key of ["from", "to", "group", "measure", "branch"]) query.set(key, String(form.get(key)));
    if (force) query.set("refresh", "1");
    const withDebts = form.get("group") === "Customer Group" && form.get("measure") === "Value";
    setDebtBusy(withDebts);
    if (withDebts) {
      const date = String(form.get("to")) < today() ? String(form.get("to")) : today();
      const debtQuery = new URLSearchParams({ branch: String(form.get("branch")), date });
      if (force) debtQuery.set("refresh", "1");
      void fetch("/api/qararah365/debts?" + debtQuery, { cache: "no-store" })
        .then(async response => { const data = await response.json();
          if (!response.ok) throw new Error(data.error || "تعذر جلب المديونية.");
          if (!Array.isArray(data.rows) || !Array.isArray(data.customerCredits) || data.date !== date)
            throw new Error("بيانات المديونية غير مكتملة.");
          return data as DebtReport & { _cache?: CacheInfo }; })
        .then(data => { if (currentRequest === requestId.current) setDebts(data); })
        .catch(cause => { if (currentRequest === requestId.current) setDebtError(cause instanceof Error ? cause.message : "تعذر جلب المديونية."); })
        .finally(() => { if (currentRequest === requestId.current) setDebtBusy(false); });
    }
    try {
      const response = await fetch("/api/qararah365/sales?" + query, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "تعذر جلب التقرير.");
      if (currentRequest === requestId.current) { setReport(data); setForce(false); }
    } catch (cause) { if (currentRequest === requestId.current)
      setError(cause instanceof Error ? cause.message : "تعذر جلب التقرير."); }
    finally { if (currentRequest === requestId.current) setBusy(false); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تحليل المبيعات</h1>
      <p>فواتير المبيعات من ERPNext · {connection.company}</p>
      <a className="bi-report-link" href="/qararah365/group-collections">مديونية وتحصيل مجموعات العملاء</a></header>
    {!connection.configured && <p role="status" className="bi-error">الربط ينتظر إعداد مفاتيح ERPNext على سيرفر HR.</p>}
    <form ref={formRef} onSubmit={run} className="bi-filters">
      <label>الفرع<select name="branch" value={branch} disabled={busy} onChange={event => { requestId.current++;
        setBranch(event.target.value); setReport(null); setDebts(null); setDebtBusy(false); setDebtError("");
        setSelectedGroup(null); setError(""); }}>
        {connections.map(item => <option key={item.id} value={item.id} disabled={!item.configured}>{item.name}</option>)}
      </select></label>
      <label>من تاريخ<input type="date" name="from" required defaultValue={year + "-01-01"} /></label>
      <label>إلى تاريخ<input type="date" name="to" required defaultValue={year + "-12-31"} /></label>
      <label>التحليل حسب<select name="group">{groups.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label>المقياس<select name="measure"><option value="Value">القيمة</option><option value="Quantity">الكمية</option></select></label>
      <label><span><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> تحديث مباشر من ERPNext</span></label>
      <button disabled={busy || !connection.configured}>{busy ? "جارٍ جلب التقرير…" : "جلب التقرير من ERPNext"}</button>
      <button type="button" onClick={saveFilters}>حفظ الفلاتر</button>
      <button type="button" onClick={loadFilters}>تحميل المحفوظ</button>
    </form>
    {savedMessage && <p role="status">{savedMessage}</p>}
    {error && <p role="alert" className="bi-error">{error}</p>}
    {!report && !busy && !error && <p className="bi-empty">اختر الفترة وطريقة التحليل ثم اضغط جلب التقرير.</p>}
    {report && <section aria-label="نتائج تحليل المبيعات">
      <Freshness cache={report._cache} fetchedAt={report.fetchedAt} />
      <ReportBrief title="تحليل المبيعات" source={report.branchName + " · " + reportSourceLabel(report._cache) + " · " + report.filters.from + " — " + report.filters.to}
        date={report.fetchedAt} points={[
          ...(report.filters.measure === "Value" ? ["إجمالي المبيعات المعروضة للفترة " + reportNumber(report.rows.filter(r => !Number(r.indent) && r.entity).reduce((s, r) => s + (Number(r.total) || 0), 0)) + " بعملة الشركة."] : ["التقرير يعرض الكميات حسب وحداتها الأصلية."]),
          "عدد صفوف التقرير " + reportNumber(report.rows.length) + " · التصنيف " + (groups.find(([v]) => v === report.filters.group)?.[1] || report.filters.group) + ".",
        ]} />
      {report.filters.group === "Customer Group" && report.filters.measure === "Value" &&
        <section className="bi-group-ranking" aria-label="ترتيب مبيعات مجموعات العملاء">
          <h2>مبيعات ومديونية مجموعات العملاء · من الأعلى مبيعاً</h2>
          <p>المبيعات خلال {report.filters.from} — {report.filters.to} بعملة الشركة. المديونية رصيد العملاء المتبقي حتى {debts?.date || (report.filters.to < today() ? report.filters.to : today())}، وقد تشمل فواتير من سنوات سابقة. كل مجموعة تُحسب مباشرة؛ إجمالي المجموعة الرئيسية مع فروعها للمعلومة فقط.</p>
          {debtBusy && <p role="status">جارٍ جلب المديونية لكل مجموعة عميل…</p>}
          {debtError && <p role="alert" className="bi-error">المبيعات متاحة، لكن المديونية غير متاحة: {debtError}</p>}
          {debts && <p className="report-freshness">مصدر المديونية: {reportSourceLabel(debts._cache)} · بتاريخ {debts.date}
            {debts.agingAvailable ? " · المتأخر محسوب من تاريخ الاستحقاق" : " · أعمار الديون غير متاحة"}</p>}
          <div className="bi-table report-responsive"><table><thead><tr>
            <th>الترتيب</th><th>مجموعة العميل</th><th>مبيعات المجموعة مباشرة</th><th>المديونية المباشرة</th>
            <th>منها متأخر</th><th>أرصدة دائنة منفصلة</th><th>المبيعات مع المجموعات الفرعية</th>
          </tr></thead><tbody>{customerGroupRows.map((item, index) => <tr key={`${item.depth}:${item.name}`}>
            <td data-label="الترتيب">{index + 1}</td>
            <td data-label="مجموعة العميل"><button type="button" className="bi-group-link" onClick={() => setSelectedGroup(selectedGroup === item.name ? null : item.name)}>
              {item.name}</button>{item.hasChildren && <small>مجموعة رئيسية</small>}</td>
            <td data-label="مبيعات المجموعة مباشرة">{reportNumber(item.directSales)}</td>
            <td data-label="المديونية المباشرة">{debts ? (groupDebts.get(item.name)?.map(row => `${reportNumber(row.balance)} ${row.currency}`).join("، ") || "0") : "غير متاحة"}</td>
            <td data-label="منها متأخر">{debts?.agingAvailable ? (groupDebts.get(item.name)?.map(row => `${reportNumber(row.overdue || 0)} ${row.currency}`).join("، ") || "0") : "غير متاح"}</td>
            <td data-label="أرصدة دائنة منفصلة">{debts ? (groupDebts.get(item.name)?.filter(row => row.credits > 0)
              .map(row => `${reportNumber(row.credits)} ${row.currency}`).join("، ") || "0") : "غير متاحة"}</td>
            <td data-label="المبيعات مع المجموعات الفرعية">{item.hasChildren ? reportNumber(item.salesWithChildren) : "—"}</td>
          </tr>)}</tbody></table></div>
          <p className="bi-summary"><strong>إجمالي المبيعات دون تكرار: {reportNumber(customerGroupSales.reduce((sum, item) => sum + item.directSales, 0))}</strong></p>
          {selectedGroup && debts && <div className="bi-group-customers"><h3>عملاء {selectedGroup} ومديونيتهم المباشرة</h3>
            <p>تظهر حسابات العملاء المرتبطين بهذه المجموعة نفسها. الأرصدة الدائنة منفصلة؛ لا تُطرح من دين عميل آخر دون تسوية محاسبية.</p>
            <div className="bi-table report-responsive"><table><thead><tr><th>العميل</th><th>الدين</th><th>منه متأخر</th><th>العملة</th></tr></thead><tbody>
              {debts.rows.filter(row => row.group === selectedGroup).sort((a, b) => b.balance - a.balance)
                .map(row => <tr key={row.id}><td data-label="العميل">{row.name}</td><td data-label="الدين">{reportNumber(row.balance)}</td>
                  <td data-label="منه متأخر">{row.overdue === null ? "غير متاح" : reportNumber(row.overdue)}</td>
                  <td data-label="العملة">{row.currency}</td></tr>)}
              {!debts.rows.some(row => row.group === selectedGroup) && <tr><td colSpan={4}>لا توجد مديونية موجبة لهذه المجموعة.</td></tr>}
            </tbody></table></div>
            {debts.customerCredits.some(row => row.group === selectedGroup) && <div className="bi-table report-responsive"><table>
              <thead><tr><th>العميل صاحب الرصيد الدائن</th><th>الرصيد الدائن</th><th>العملة</th></tr></thead><tbody>
                {debts.customerCredits.filter(row => row.group === selectedGroup).map(row => <tr key={row.id}>
                  <td data-label="العميل">{row.name}</td><td data-label="الرصيد الدائن">{reportNumber(row.balance)}</td>
                  <td data-label="العملة">{row.currency}</td></tr>)}
              </tbody></table></div>}</div>}
        </section>}
      <SalesInsights key={report.fetchedAt} report={report} connections={connections} category={category} setCategory={setCategory} />
      <div className="bi-tools">
        <label>ترتيب الأصناف<select value={ranking} disabled={report.filters.group !== "Item"} onChange={event => setRanking(event.target.value as Ranking)}>
          {Object.entries(rankingNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label><input type="checkbox" checked={excludeSmall} disabled={report.filters.group !== "Item"} onChange={event => setExcludeSmall(event.target.checked)} /> استبعاد الكميات الأقل من متر</label>
        <button onClick={() => void exportExcel()} disabled={exporting || !rows.length}>تصدير Excel</button>
      </div>
      <ReportPrintButtons />
      <div className="bi-summary"><strong>{report.branchName} · تم الاتصال وجلب {report.rows.length} صفاً</strong>
        <span>{report.filters.from} — {report.filters.to} · {groups.find(([value]) => value === report.filters.group)?.[1]} · {report.filters.measure === "Value" ? "القيمة" : "الكمية"}</span>
        <span>زمن الاستجابة {number.format(report.responseMs / 1000)} ثانية · آخر جلب {new Date(report.fetchedAt).toLocaleString("ar-LY")}</span></div>
      <p>الإجماليات معروضة كما أعادها ERPNext. الصفوف قد تشمل مجموعات رئيسية وفرعية، لذلك لا تُجمع معاً.</p>
      <details className="report-detail" open={report.filters.group !== "Customer Group" || report.filters.measure !== "Value"}>
        <summary>تفاصيل التقرير الأصلية من ERPNext</summary>
        {rows.length === 0 ? <p>لا توجد بيانات لهذه الفترة.</p> : sections.map(section => <div key={section.name}><h2>{section.name}</h2><div className="bi-table report-responsive"><table>
        <thead><tr>{report.columns.map(column => <th key={column.fieldname}>{column.label}</th>)}</tr></thead>
        <tbody>{section.rows.map((row, index) => <tr key={index}>{report.columns.map((column, col) =>
          <td key={column.fieldname} data-label={column.label} style={col === 0 ? { paddingInlineStart: 14 + Math.min(Number(row.indent) || 0, 8) * 16 } : undefined}>
            {typeof row[column.fieldname] === "number" ? number.format(row[column.fieldname] as number) : row[column.fieldname] ?? "—"}
          </td>)}</tr>)}</tbody>
      </table></div></div>)}
      </details>
    </section>}
  </main>;
}
