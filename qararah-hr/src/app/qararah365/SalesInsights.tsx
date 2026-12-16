"use client";

import { useState } from "react";
import type { SalesReport } from "@/lib/erpnext-sales";
import { itemCategory } from "@/lib/sales-analysis";

const format = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });
type Connection = { id: string; name: string; configured: boolean };

function totals(report: SalesReport) {
  const roots = report.rows.filter(row => !Number(row.indent));
  return report.columns.filter(column => column.fieldname === "total" || /\d{4}/.test(column.fieldname)).map(column => ({
    label: column.label,
    value: roots.reduce((sum, row) => sum + (Number(row[column.fieldname]) || 0), 0),
  }));
}

export default function SalesInsights({ report, connections, category, setCategory }: {
  report: SalesReport; connections: Connection[]; category: string; setCategory: (value: string) => void;
}) {
  const [comparison, setComparison] = useState<{ name: string; value: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const months = totals(report);
  const total = report.rows.filter(row => !Number(row.indent)).reduce((sum, row) => sum + (Number(row.total) || 0), 0);
  const monthly = months.filter((_, index) => index < months.length - 1);
  const max = Math.max(1, ...monthly.map(month => Math.abs(month.value)));
  const items = report.filters.group === "Item" ? new Set(report.rows.map(row => row.entity).filter(Boolean)).size : null;
  const customers = report.filters.group === "Customer" ? new Set(report.rows.map(row => row.entity).filter(Boolean)).size : null;
  async function compare(mode: "branches" | "year") {
    setLoading(true); setMessage(""); setComparison([]);
    const branches = mode === "branches" ? connections.filter(item => item.configured) : [];
    const start = new Date(report.filters.from + "T00:00:00Z");
    const end = new Date(report.filters.to + "T00:00:00Z");
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    end.setUTCFullYear(end.getUTCFullYear() - 1);
    const requests = mode === "branches"
      ? branches.map(item => ({ name: item.name, branch: item.id, from: report.filters.from, to: report.filters.to }))
      : [{ name: "الفترة السابقة من السنة الماضية", branch: report.filters.branch || "enbaak", from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) }];
    const results: { name: string; value: number }[] = [];
    const failures: string[] = [];
    for (const request of requests) {
      try {
        const query = new URLSearchParams({ ...request, group: report.filters.group, measure: report.filters.measure });
        const response = await fetch("/api/qararah365/sales?" + query, { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error();
        const result = data as SalesReport;
        results.push({ name: request.name, value: result.rows.filter(row => !Number(row.indent))
          .reduce((sum, row) => sum + (Number(row.total) || 0), 0) });
      } catch { failures.push(request.name); }
    }
    setComparison(mode === "year" ? [{ name: "الفترة الحالية", value: total }, ...results] : results);
    if (mode === "year" && results[0]?.value) {
      const change = (total - results[0].value) / Math.abs(results[0].value) * 100;
      setMessage("التغير السنوي " + format.format(change) + "٪");
    }
    if (failures.length) setMessage("تعذر جلب " + failures.join("، "));
    if (!requests.length) setMessage("لا توجد اتصالات مهيأة للمقارنة.");
    setLoading(false);
  }
  async function compareMonth() {
    setLoading(true); setMessage(""); setComparison([]);
    const end = new Date(report.filters.to + "T00:00:00Z");
    const day = end.getUTCDate();
    const currentStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    const previousStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1));
    const previousLast = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 0)).getUTCDate();
    const previousEnd = new Date(Date.UTC(previousStart.getUTCFullYear(), previousStart.getUTCMonth(), Math.min(day, previousLast)));
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    try {
      const periods = [[iso(currentStart), iso(end)], [iso(previousStart), iso(previousEnd)]];
      const values = await Promise.all(periods.map(async ([from, to]) => {
        const query = new URLSearchParams({ branch: report.filters.branch || "enbaak", from, to, group: report.filters.group, measure: "Value" });
        const response = await fetch("/api/qararah365/sales?" + query, { cache: "no-store" });
        const data = await response.json() as SalesReport;
        if (!response.ok) throw new Error();
        return data.rows.filter(r => !Number(r.indent) && r.entity).reduce((s, r) => s + (Number(r.total) || 0), 0);
      }));
      setComparison(values.map((value, i) => ({ name: periods[i].join(" — "), value })));
      setMessage(values[1] ? "التغير الشهري حتى اليوم المناظر " + format.format((values[0] - values[1]) / Math.abs(values[1]) * 100) + "٪" : "لا توجد قيمة أساس لحساب نسبة التغير.");
    } catch { setMessage("تعذر جلب المقارنة الشهرية."); }
    finally { setLoading(false); }
  }
  return <div className="bi-insights">
    <div className="bi-cards">
      <article><span>{report.filters.measure === "Value" ? "إجمالي المبيعات" : "إجمالي الكمية"}</span><strong>{format.format(total)}</strong></article>
      {items !== null && <article><span>عدد الأصناف</span><strong>{format.format(items)}</strong></article>}
      {customers !== null && <article><span>عدد العملاء</span><strong>{format.format(customers)}</strong></article>}
      <article><span>الفرع</span><strong>{report.branchName}</strong></article>
    </div>
    <h2>التوزيع الشهري</h2>
    <div className="bi-chart">{monthly.map(month => <div key={month.label} className="bi-chart-column" title={format.format(month.value)}>
      <span>{format.format(month.value)}</span><i style={{ height: Math.max(2, Math.abs(month.value) / max * 150) }} /><small>{month.label}</small>
    </div>)}</div>
    <div className="bi-tools">
      <label>تصنيف الصنف<select value={category} onChange={event => setCategory(event.target.value)} disabled={report.filters.group !== "Item"}>
        {["الكل", "جملة", "قص مخصوص", "خدمات", "غير مصنف"].map(name => <option key={name}>{name}</option>)}
      </select></label>
      <button disabled={loading} onClick={() => void compare("branches")}>مقارنة الفروع</button>
      <button disabled={loading} onClick={() => void compare("year")}>مقارنة السنة السابقة</button>
      <button disabled={loading} onClick={() => void compareMonth()}>مقارنة الشهر السابق</button>
    </div>
    {loading && <p role="status">جارٍ جلب المقارنة…</p>}
    {message && <p role="status">{message}</p>}
    {comparison.length > 0 && <div className="bi-cards">{comparison.map(item => <article key={item.name}><span>{item.name}</span><strong>{format.format(item.value)}</strong></article>)}</div>}
  </div>;
}
