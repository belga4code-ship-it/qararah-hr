"use client";

import { useState, type FormEvent } from "react";
import type { StockResult } from "@/lib/erpnext-stock";
import { itemCategory, itemUnit } from "@/lib/sales-analysis";
import { stockSearch } from "@/lib/stock-search";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, reportSourceLabel, type CacheInfo } from "../ReportPresentation";
import StockTransferSuggestions from "./StockTransferSuggestions";
import { PriceCells, priceHeaders, priceValues, useInvoicePrices } from "./InvoicePrices";

const reports = [["Stock Balance", "رصيد المخزون"], ["Stock Ageing", "أعمار المخزون"], ["Stock Ledger", "حركات المخزون"]];
const number = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });

export default function StockWorkspace({ branches }: { branches: { id: string; name: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(branches[0].id);
  const [report, setReport] = useState("Stock Balance");
  const [from, setFrom] = useState(() => new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [warehouse, setWarehouse] = useState("");
  const [item, setItem] = useState("");
  const [search, setSearch] = useState("");
  const [loadedWarehouse, setLoadedWarehouse] = useState("");
  const [category, setCategory] = useState("الكل");
  const [movement, setMovement] = useState("all");
  const [minimum, setMinimum] = useState(0);
  const [velocity, setVelocity] = useState<Record<string, number> | null>(null);
  const [result, setResult] = useState<(StockResult & { _cache?: CacheInfo }) | null>(null);
  const [force, setForce] = useState(false);
  const [visibleFields, setVisibleFields] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState({ branch, report, from, to, item });
  const [showAllPrices, setShowAllPrices] = useState(false);
  const columns = (result?.columns ?? []).filter(column => visibleFields.includes(column.fieldname));
  const matches = stockSearch(search, loadedWarehouse);
  const warehouseNames = [...new Set((result?.rows ?? []).map(row => String(row.warehouse || "")).filter(Boolean))];
  const rows = (result?.rows ?? []).filter(row => {
    if (!matches(row)) return false;
    const code = { entity: row.item_code, stock_uom: row.stock_uom };
    const categoryMatches = category === "الكل" || itemCategory(code) === category;
    const balance = Number(row.bal_qty);
    const matchesMovement = movement === "all" ||
      (movement === "stagnant" && balance > 0 && !Number(row.in_qty) && !Number(row.out_qty)) ||
      (movement === "low" && balance <= minimum) || (movement === "negative" && balance < 0);
    return snapshot.report !== "Stock Balance" || (categoryMatches && matchesMovement);
  });
  const lookup = Boolean(search.trim() || loadedWarehouse || snapshot.item);
  const showPrices = snapshot.report === "Stock Balance" && (lookup || showAllPrices);
  const codes = showPrices ? [...new Set(rows.map(row => String(row.item_code ?? "")).filter(Boolean))] : [];
  const invoices = useInvoicePrices(snapshot.branch, snapshot.to, codes);
  const priceColumns = showPrices && priceHeaders.map(label => <th key={label}>{label}</th>);
  async function load(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setResult(null); setVelocity(null);
    invoices.reset(); setShowAllPrices(false);
    try {
      const response = await fetch("/api/qararah365/stock?" + new URLSearchParams({ branch, report, from, to, warehouse, item, refresh: force ? "1" : "0" }), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const preferred = ["item_code", "item_name", "item_group", "warehouse", "stock_uom", "bal_qty", "bal_val", "in_qty", "out_qty", "reserved_stock"];
      const selected = report === "Stock Balance" ? data.columns.filter((c: { fieldname: string }) => preferred.includes(c.fieldname)) : data.columns;
      setVisibleFields((selected.length ? selected : data.columns).map((c: { fieldname: string }) => c.fieldname));
      setResult(data); setSnapshot({ branch, report, from, to, item });
      setSearch(""); setLoadedWarehouse("");
      setForce(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر جلب المخزون."); }
    finally { setBusy(false); }
  }
  async function loadVelocity() {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/qararah365/stock?" + new URLSearchParams({
        branch: snapshot.branch, from: snapshot.from, to: snapshot.to, mode: "velocity",
      }), { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setVelocity(Object.fromEntries(data.rows.map((row: Record<string, string | number>) => [String(row.entity), Number(row.total) || 0])));
    } catch { setError("تعذر جلب مبيعات الأصناف."); }
    finally { setBusy(false); }
  }
  function coverage(row: Record<string, string | number | null>) {
    const sold = velocity?.[String(row.item_code)] ?? 0;
    const days = Math.max(1, Math.round((Date.parse(snapshot.to) - Date.parse(snapshot.from)) / 86400000) + 1);
    return sold > 0 ? Math.max(0, Number(row.bal_qty) || 0) / (sold / days) : null;
  }
  const warehouses = new Map<string, { items: number; value: number }>();
  if (snapshot.report === "Stock Balance") for (const row of rows) {
    const name = String(row.warehouse || "غير محدد");
    const entry = warehouses.get(name) ?? { items: 0, value: 0 };
    entry.items++; entry.value += Number(row.bal_val) || 0; warehouses.set(name, entry);
  }
  async function excel() {
    if (!result) return;
    try {
      const Excel = (await import("exceljs")).default;
      const workbook = new Excel.Workbook();
      const sheet = workbook.addWorksheet("المخزون", { views: [{ rightToLeft: true }] });
      sheet.addRow([...columns.map(c => c.label), ...(snapshot.report === "Stock Balance" ? ["التصنيف", "وحدة القياس"] : []),
        ...(showPrices ? priceHeaders : []), ...(velocity ? ["مبيعات الفترة بكل المستودعات", "تغطية تقديرية بالأيام"] : [])]);
      for (const row of rows) {
        sheet.addRow([...columns.map(c => row[c.fieldname] ?? ""), ...(snapshot.report === "Stock Balance" ? [itemCategory({ entity: row.item_code }), itemUnit(row)] : []),
          ...(showPrices ? priceValues(invoices.prices.get(String(row.item_code))) : []),
          ...(velocity ? [velocity[String(row.item_code)] ?? 0, coverage(row) ?? ""] : [])]);
      }
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      sheet.columns.forEach(column => { column.width = 22; });
      const url = URL.createObjectURL(new Blob([new Uint8Array(await workbook.xlsx.writeBuffer())]));
      const link = document.createElement("a"); link.href = url; link.download = "Qararah-Stock.xlsx"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel."); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تحليل المخزون</h1></header>
    <form className="bi-filters" onSubmit={load}>
      <label>الفرع<select value={branch} onChange={e => setBranch(e.target.value)}>{branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>التقرير<select value={report} onChange={e => setReport(e.target.value)}>{reports.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label>من<input type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى<input type="date" required value={to} onChange={e => setTo(e.target.value)} /></label>
      <label>المستودع<input value={warehouse} placeholder="كل المستودعات" onChange={e => setWarehouse(e.target.value)} /></label>
      <label>كود الصنف<input value={item} placeholder="كل الأصناف" onChange={e => setItem(e.target.value)} /></label>
      <label><span><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> تحديث مباشر</span></label>
      <button disabled={busy || !branches.find(b => b.id === branch)?.configured}>{busy ? "جارٍ الجلب…" : "جلب التقرير"}</button>
    </form>
    {error && <p role="alert" className="bi-error">{error}</p>}
    {result && <>
      <Freshness cache={result._cache} fetchedAt={result.fetchedAt} />
      <section className="stock-lookup" aria-label="البحث في الأصناف المحمّلة">
        <div className="stock-search">
          <label>البحث باسم الصنف أو الكود
            <input type="search" value={search} onChange={e => setSearch(e.target.value)}
              placeholder="اكتب جزءاً من اسم الصنف أو كوده" />
          </label>
          {warehouseNames.length > 1 && <label>المستودع ضمن النتائج
            <select value={loadedWarehouse} onChange={e => setLoadedWarehouse(e.target.value)}>
              <option value="">كل المستودعات المحمّلة</option>
              {warehouseNames.map(name => <option key={name}>{name}</option>)}
            </select>
          </label>}
          {(search || loadedWarehouse) && <button type="button" onClick={() => { setSearch(""); setLoadedWarehouse(""); }}>مسح البحث</button>}
        </div>
        <p role="status">{rows.length ? `${result.branch} · ${reportNumber(rows.length)} من ${reportNumber(result.rows.length)} صف`
          : "لا توجد نتائج مطابقة. راجع البحث وفلاتر التقرير."}</p>
        {snapshot.report === "Stock Balance" && rows.length > 0 && !lookup &&
          <label><input type="checkbox" checked={showAllPrices} onChange={e => setShowAllPrices(e.target.checked)} /> عرض أسعار الفواتير لكل النتائج</label>}
        {showPrices && rows.length > 0 && <p>أسعار الوحدة بعملة الفاتورة في الفرع حتى {snapshot.to}، لجميع المستودعات وبدون المرتجعات.
          {invoices.loading && " جارٍ جلب الأسعار…"}
          {invoices.failed && <button type="button" onClick={invoices.retry}>إعادة جلب الأسعار المتعذرة</button>}
        </p>}
        {snapshot.report === "Stock Balance" && rows.length > 0 && lookup &&
          <div className="bi-table report-responsive"><table aria-label="رصيد الأصناف حسب المستودع">
            <thead><tr><th>اسم الصنف</th><th>المستودع</th><th>كمية الرصيد</th>{priceColumns}<th>كود الصنف</th></tr></thead>
            <tbody>{rows.map((row, index) => <tr key={index}>
              <td data-label="اسم الصنف">{row.item_name || row.item_code || "—"}</td>
              <td data-label="المستودع">{row.warehouse || "غير محدد"}</td>
              <td data-label="كمية الرصيد"><span><strong>{row.bal_qty == null || row.bal_qty === "" ? "—" : reportNumber(Number(row.bal_qty))}</strong> {itemUnit(row)}</span></td>
              <PriceCells prices={invoices.prices.get(String(row.item_code))} />
              <td data-label="كود الصنف"><bdi>{row.item_code}</bdi></td>
            </tr>)}</tbody>
          </table></div>}
      </section>
      <ReportBrief title="تحليل المخزون" source={result.branch + " · " + reportSourceLabel(result._cache) + " · " + snapshot.to} date={result.fetchedAt}
        points={snapshot.report === "Stock Balance" ? [
          "عدد صفوف الأصناف المعروضة " + reportNumber(rows.length) + ".",
          "صفوف برصيد سالب " + reportNumber(rows.filter(r => Number(r.bal_qty) < 0).length) + ".",
          "صفوف برصيد موجب دون حركة خلال الفترة " + reportNumber(rows.filter(r => Number(r.bal_qty) > 0 && !Number(r.in_qty) && !Number(r.out_qty)).length) + ".",
        ] : ["عدد صفوف التقرير " + reportNumber(rows.length) + "."]} />
      <div className="bi-summary">{result.branch} · {snapshot.from} — {snapshot.to} · {rows.length} صف</div>
      {snapshot.report === "Stock Balance" && <>
        <div className="bi-cards"><article><span>قيمة الرصيد المعروض</span><strong>{number.format(rows.reduce((sum, r) => sum + (Number(r.bal_val) || 0), 0))} د.ل</strong></article></div>
        {warehouses.size > 0 && <details><summary>مقارنة المستودعات</summary>
          <div className="bi-table"><table><thead><tr><th>المستودع</th><th>عدد صفوف الأصناف</th><th>قيمة الرصيد د.ل</th></tr></thead>
            <tbody>{[...warehouses].map(([name, entry]) => <tr key={name}><td>{name}</td><td>{entry.items}</td><td>{number.format(entry.value)}</td></tr>)}</tbody>
          </table></div>
        </details>}
        <div className="bi-tools">
          <label>التصنيف<select value={category} onChange={e => setCategory(e.target.value)}>{["الكل", "جملة", "قص مخصوص", "خدمات", "غير مصنف"].map(c => <option key={c}>{c}</option>)}</select></label>
          <label>الحركة<select value={movement} onChange={e => setMovement(e.target.value)}><option value="all">الكل</option><option value="stagnant">دون وارد أو صادر بالفترة</option><option value="low">رصيد منخفض</option><option value="negative">رصيد سالب</option></select></label>
          <label>حد الرصيد<input type="number" value={minimum} onChange={e => setMinimum(Number(e.target.value))} /></label>
          <button disabled={busy} onClick={() => void loadVelocity()}>تحليل سرعة البيع والتغطية</button>
        </div>
        <p>الكميات معروضة بوحداتها الأصلية، ومنها المتر الطولي والمربع.</p>
        {velocity && <p>التغطية تستخدم مبيعات الصنف في الشركة خلال الفترة ومخزون المستودع المعروض. مبيعات الصنف تشمل جميع مستودعات الشركة.</p>}
        {!search.trim() && !loadedWarehouse && <StockTransferSuggestions key={result.fetchedAt} stock={result} branches={branches} branch={snapshot.branch} from={snapshot.from} to={snapshot.to} />}
      </>}
      <details className="bi-tools"><summary>اختيار أعمدة التقرير</summary>{result.columns.map(c => <label key={c.fieldname}><input type="checkbox" checked={visibleFields.includes(c.fieldname)} onChange={e => setVisibleFields(current => e.target.checked ? [...current, c.fieldname] : current.filter(f => f !== c.fieldname))} />{c.label}</label>)}</details>
      <div className="bi-tools"><button disabled={invoices.loading} onClick={() => void excel()}>تصدير Excel</button></div>
      <ReportPrintButtons disabled={invoices.loading} />
      <div className="report-detail">
      <div className="bi-table report-responsive"><table><thead><tr>{columns.map(c => <th key={c.fieldname}>{c.label}</th>)}
        {snapshot.report === "Stock Balance" && <><th>التصنيف</th><th>الوحدة</th></>}
        {priceColumns}
        {velocity && <><th>كمية مباعة بالشركة</th><th>تغطية بالأيام</th></>}
      </tr></thead><tbody>{rows.map((row, index) => <tr key={index}>
        {columns.map(c => <td key={c.fieldname} data-label={c.label}>{typeof row[c.fieldname] === "number" ? number.format(row[c.fieldname] as number) : row[c.fieldname] ?? "—"}</td>)}
        {snapshot.report === "Stock Balance" && <><td data-label="التصنيف">{itemCategory({ entity: row.item_code })}</td><td data-label="الوحدة">{itemUnit(row)}</td></>}
        {showPrices && <PriceCells prices={invoices.prices.get(String(row.item_code))} />}
        {velocity && <><td data-label="كمية مباعة بالشركة">{number.format(velocity[String(row.item_code)] ?? 0)}</td><td data-label="التغطية بالأيام">{coverage(row) === null ? "—" : number.format(coverage(row)!)}</td></>}
      </tr>)}</tbody></table></div>
      </div>
    </>}
  </main>;
}
