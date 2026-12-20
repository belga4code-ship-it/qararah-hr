"use client";

import { useState, type FormEvent } from "react";
import type { ProfitReport } from "@/lib/qararah-profit-report";
import { tripoliDate } from "@/lib/qararah-exchange";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel, type CacheInfo } from "../ReportPresentation";

const groups = [["Item Code", "الصنف"], ["Item Group", "مجموعة الصنف"], ["Customer", "العميل"], ["Customer Group", "مجموعة العميل"], ["Invoice", "الفاتورة"]];
type CustomerGroupProfit = { name: string; currency: string; sales: number; profit: number };

export default function ProfitWorkspace({ branches }: { branches: { id: string; name: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(branches[0].id);
  const [to, setTo] = useState(tripoliDate);
  const [from, setFrom] = useState(() => tripoliDate().slice(0, 8) + "01");
  const [group, setGroup] = useState("Item Code");
  const [force, setForce] = useState(false);
  const [report, setReport] = useState<(ProfitReport & { _cache?: CacheInfo }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setReport(null);
    try {
      const response = await fetch("/api/qararah365/profit?" + new URLSearchParams({ branch, from, to, group, refresh: force ? "1" : "0" }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setReport(body); setForce(false);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر جلب التقرير."); }
    finally { setBusy(false); }
  }
  const totals = new Map<string, { sales: number; profit: number }>();
  for (const row of report?.rows ?? []) {
    const currency = String(row.currency || "");
    if (!currency) continue;
    const item = totals.get(currency) ?? { sales: 0, profit: 0 };
    item.sales += Number(row.selling_amount) || 0; item.profit += Number(row.gross_profit) || 0;
    totals.set(currency, item);
  }
  const charts = [...totals.keys()].map(currency => {
    const ranked = (report?.rows ?? []).filter(r => r.currency === currency && r.gross_profit != null && Number.isFinite(Number(r.gross_profit)))
      .sort((a, b) => Number(b.gross_profit) - Number(a.gross_profit));
    return { currency, highest: ranked.slice(0, 5), lowest: [...ranked].reverse().slice(0, 5) };
  });
  const customerGroupTotals = new Map<string, CustomerGroupProfit>();
  if (report?.group === "Customer Group") for (const row of report.rows) {
    const name = String(row.customer_group || "غير محدد").trim();
    const currency = String(row.currency || "").trim();
    const sales = Number(row.selling_amount), profit = Number(row.gross_profit);
    if (!currency || ["total", "grand total", "الإجمالي", "المجموع"].includes(name.toLowerCase()) ||
        row.selling_amount == null || row.gross_profit == null || !Number.isFinite(sales) || !Number.isFinite(profit)) continue;
    const key = `${currency}\u0000${name}`;
    const item = customerGroupTotals.get(key) ?? { name, currency, sales: 0, profit: 0 };
    item.sales += sales; item.profit += profit;
    customerGroupTotals.set(key, item);
  }
  const customerGroupsByCurrency = new Map<string, CustomerGroupProfit[]>();
  for (const item of customerGroupTotals.values()) {
    const group = customerGroupsByCurrency.get(item.currency) ?? [];
    group.push(item); customerGroupsByCurrency.set(item.currency, group);
  }
  for (const group of customerGroupsByCurrency.values())
    group.sort((a, b) => b.profit - a.profit || b.sales - a.sales || a.name.localeCompare(b.name, "ar"));
  async function excel() {
    if (!report) return;
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      const sheet = book.addWorksheet("الربحية", { views: [{ rightToLeft: true }] });
      sheet.addRow(report.columns.map(c => c.label));
      for (const row of report.rows) sheet.addRow(report.columns.map(c => row[c.fieldname] ?? ""));
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      sheet.columns.forEach(c => { c.width = 22; });
      const url = URL.createObjectURL(new Blob([new Uint8Array(await book.xlsx.writeBuffer())]));
      const link = document.createElement("a"); link.href = url; link.download = "Qararah-Profit.xlsx"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel."); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تحليل الربحية</h1></header>
    <form className="bi-filters" onSubmit={run}>
      <label>الفرع<select value={branch} onChange={e => setBranch(e.target.value)}>{branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>من<input required type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى<input required type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <label>التجميع<select value={group} onChange={e => setGroup(e.target.value)}>{groups.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label><span><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> تحديث مباشر</span></label>
      <button disabled={busy}>{busy ? "جارٍ الجلب…" : "جلب الربحية"}</button>
    </form>
    {error && <p className="bi-error">{error}</p>}
    {report && <>
      <Freshness cache={report._cache} fetchedAt={report.fetchedAt} />
      <ReportBrief title="تحليل الربحية" source={report.branch + " · " + reportSourceLabel(report._cache) + " · Gross Profit · " + report.from + " — " + report.to}
        date={report.fetchedAt} points={[
          "عدد صفوف التقرير " + reportNumber(report.rows.length) + ".",
          ...[...totals].map(([currency, t]) => "المبيعات " + reportNumber(t.sales) + " · الربح الإجمالي " + reportNumber(t.profit) + " " + currency + "."),
          ...(!totals.size && report.rows.length ? ["العملة غير محددة في بعض الصفوف، لذا لم نجمع قيمها."] : []),
        ]} />
      {report.group === "Customer Group" && [...customerGroupsByCurrency].map(([currency, items]) =>
        <section className="bi-group-ranking" key={currency} aria-label={`ترتيب ربح مجموعات العملاء ${currency}`}>
          <h2>الربح الإجمالي حسب مجموعة العميل · {currency}</h2>
          <p>كل صف يبين مبيعات المجموعة وربحها مباشرة، مرتباً من الأعلى ربحاً إلى الأقل. صف إجمالي ERPNext لا يُجمع مع المجموعات مرة ثانية.</p>
          <div className="bi-table report-responsive"><table><thead><tr>
            <th>الترتيب</th><th>مجموعة العميل</th><th>قيمة المبيعات</th><th>الربح الإجمالي</th><th>نسبة الربح من المبيعات</th>
          </tr></thead><tbody>{items.map((item, index) => <tr key={item.name}>
            <td data-label="الترتيب">{index + 1}</td><td data-label="مجموعة العميل">{item.name}</td>
            <td data-label="قيمة المبيعات">{reportNumber(item.sales)}</td>
            <td data-label="الربح الإجمالي">{reportNumber(item.profit)}</td>
            <td data-label="نسبة الربح من المبيعات">{item.sales === 0 ? "—" : reportNumber(item.profit / item.sales * 100) + "%"}</td>
          </tr>)}</tbody></table></div>
          <p className="bi-summary"><strong>الإجمالي دون تكرار:</strong>
            <span>المبيعات {reportNumber(items.reduce((sum, item) => sum + item.sales, 0))} {currency}</span>
            <span>الربح الإجمالي {reportNumber(items.reduce((sum, item) => sum + item.profit, 0))} {currency}</span>
          </p>
        </section>)}
      {report.group !== "Customer Group" && charts.map(chart => <section className="report-profit-chart" key={chart.currency}>
        <h2>أعلى وأقل الربح الإجمالي · {chart.currency}</h2>
        {([["الأعلى", chart.highest], ["الأقل", chart.lowest]] as const).map(([label, items]) => <div key={label}>
          <h3>{label}</h3>{items.map((r, i) => {
            const value = Number(r.gross_profit);
            const max = Math.max(1, ...[...chart.highest, ...chart.lowest].map(x => Math.abs(Number(x.gross_profit))));
            return <div className="report-bar-row" key={i}><span>{String(r.item_name || r.item_code || r.customer_group || r.customer || r.sales_invoice || "صف " + (i + 1))}</span>
              <i className={value < 0 ? "negative" : ""} style={{ width: Math.max(1, Math.abs(value) / max * 100) + "%" }} />
              <strong>{reportNumber(value)}</strong></div>;
          })}
        </div>)}
      </section>)}
      <div className="bi-tools"><button onClick={() => void excel()}>تصدير Excel</button></div>
      <ReportPrintButtons />
      <details className="report-detail" open={report.group !== "Customer Group"}>
        <summary>تفاصيل تقرير الربح الأصلية من ERPNext</summary>
        <div className="bi-table report-responsive"><table><thead><tr>{report.columns.map(c => <th key={c.fieldname}>{c.label}</th>)}</tr></thead>
        <tbody>{report.rows.map((row, i) => <tr key={i}>{report.columns.map(c => <td key={c.fieldname} data-label={c.label}>{typeof row[c.fieldname] === "number" ? reportNumber(row[c.fieldname] as number) : row[c.fieldname] ?? "—"}</td>)}</tr>)}</tbody>
        </table></div>
      </details>
    </>}
  </main>;
}
