"use client";

import { useRef, useState, type FormEvent } from "react";
import type { SalesReport } from "@/lib/erpnext-sales";
import { rankCustomerGroupSales } from "@/lib/customer-group-sales";
import { itemCategory, rankingNames, selectSalesRows, salesSections, type Ranking } from "@/lib/sales-analysis";
import SalesInsights from "./SalesInsights";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel, type CacheInfo } from "./ReportPresentation";

const groups = [["Item Group", "مجموعة الصنف"], ["Item", "الصنف"], ["Customer Group", "مجموعة العميل"], ["Customer", "العميل"]];
const number = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });

export default function SalesWorkspace({ connections }: { connections: { id: string; name: string; company: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(connections[0].id);
  const connection = connections.find(item => item.id === branch)!;
  const year = new Date().getFullYear();
  const [report, setReport] = useState<(SalesReport & { _cache?: CacheInfo }) | null>(null);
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
      setReport(null); setSavedMessage("تم تحميل الفلاتر المحفوظة.");
    } catch { setSavedMessage("تعذر تحميل الفلاتر."); }
  }
  async function exportExcel() {
    if (!report) return;
    setExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const book = new ExcelJS.Workbook();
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
    setBusy(true); setError(""); setReport(null);
    const form = new FormData(event.currentTarget);
    const query = new URLSearchParams();
    for (const key of ["from", "to", "group", "measure", "branch"]) query.set(key, String(form.get(key)));
    if (force) query.set("refresh", "1");
    try {
      const response = await fetch("/api/qararah365/sales?" + query, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "تعذر جلب التقرير.");
      setReport(data);
      setForce(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر جلب التقرير."); }
    finally { setBusy(false); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تحليل المبيعات</h1>
      <p>فواتير المبيعات من ERPNext · {connection.company}</p></header>
    {!connection.configured && <p role="status" className="bi-error">الربط ينتظر إعداد مفاتيح ERPNext على سيرفر HR.</p>}
    <form ref={formRef} onSubmit={run} className="bi-filters">
      <label>الفرع<select name="branch" value={branch} disabled={busy} onChange={event => { setBranch(event.target.value); setReport(null); setError(""); }}>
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
          <h2>مبيعات مجموعات العملاء · من الأعلى للأقل</h2>
          <p>الترتيب حسب مبيعات كل مجموعة مباشرة. إجمالي المجموعة الرئيسية يشمل مجموعاتها الفرعية، ويظهر للمعلومة فقط حتى لا تُحسب المبيعات مرتين.</p>
          <div className="bi-table report-responsive"><table><thead><tr>
            <th>الترتيب</th><th>مجموعة العميل</th><th>مبيعات المجموعة مباشرة</th><th>الإجمالي مع المجموعات الفرعية</th>
          </tr></thead><tbody>{customerGroupSales.map((item, index) => <tr key={`${item.depth}:${item.name}`}>
            <td data-label="الترتيب">{index + 1}</td>
            <td data-label="مجموعة العميل">{item.name}{item.hasChildren && <small>مجموعة رئيسية</small>}</td>
            <td data-label="مبيعات المجموعة مباشرة">{reportNumber(item.directSales)}</td>
            <td data-label="الإجمالي مع المجموعات الفرعية">{item.hasChildren ? reportNumber(item.salesWithChildren) : "—"}</td>
          </tr>)}</tbody></table></div>
          <p className="bi-summary"><strong>إجمالي المبيعات دون تكرار: {reportNumber(customerGroupSales.reduce((sum, item) => sum + item.directSales, 0))}</strong></p>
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
