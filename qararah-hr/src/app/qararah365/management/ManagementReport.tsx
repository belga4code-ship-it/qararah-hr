"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SalesReport } from "@/lib/erpnext-sales";
import type { DebtReport } from "@/lib/erpnext-debts";
import type { StockResult } from "@/lib/erpnext-stock";
import type { ProfitReport } from "@/lib/qararah-profit-report";
import { tripoliDate } from "@/lib/qararah-exchange";
import { Freshness, ReportBrief, ReportPrintButtons, reportNumber, type CacheInfo } from "../ReportPresentation";

type Cached<T> = T & { _cache?: CacheInfo };
type Section<T> = { data: Cached<T> | null; error: string };
type InvoiceSummary = { count: number; fetchedAt: string; rows: {
  name: string; posting_date: string; customer: string; grand_total: number; currency: string;
}[] };

export default function ManagementReport({ branches }: { branches: { id: string; name: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState(branches[0].id);
  const [from, setFrom] = useState(() => tripoliDate().slice(0, 8) + "01");
  const [to, setTo] = useState(tripoliDate);
  const [snapshot, setSnapshot] = useState<{ branch: string; from: string; to: string; at: string } | null>(null);
  const [sales, setSales] = useState<Section<SalesReport>>({ data: null, error: "" });
  const [items, setItems] = useState<Section<SalesReport>>({ data: null, error: "" });
  const [stock, setStock] = useState<Section<StockResult>>({ data: null, error: "" });
  const [debts, setDebts] = useState<Section<DebtReport>>({ data: null, error: "" });
  const [profit, setProfit] = useState<Section<ProfitReport>>({ data: null, error: "" });
  const [invoices, setInvoices] = useState<Section<InvoiceSummary>>({ data: null, error: "" });
  const [busy, setBusy] = useState(false);
  const [retryingProfit, setRetryingProfit] = useState(false);
  const [stage, setStage] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [cacheMessage, setCacheMessage] = useState("");
  const invalidPeriod = from > to || (Date.parse(to) - Date.parse(from)) / 86400000 > 366;
  const loadReport = useCallback(async (branch: string, from: string, to: string, refresh: string) => {
    setBusy(true);
    setSnapshot({ branch, from, to, at: new Date().toISOString() });
    setSales({ data: null, error: "" }); setStock({ data: null, error: "" }); setDebts({ data: null, error: "" });
    setItems({ data: null, error: "" }); setProfit({ data: null, error: "" }); setInvoices({ data: null, error: "" });
    async function get<T>(path: string, params: Record<string, string>, set: (s: Section<T>) => void) {
      try {
        const response = await fetch(path + "?" + new URLSearchParams({ ...params, branch, refresh }), { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || "تعذر الجلب.");
        set({ data: body, error: "" });
      } catch (e) { set({ data: null, error: e instanceof Error ? e.message : "تعذر الجلب." }); }
    }
    setStage("الفواتير");
    await get("/api/qararah365/invoices", { from, to }, setInvoices);
    setStage("مجموعات المبيعات");
    await get("/api/qararah365/sales", { from, to, group: "Item Group", measure: "Value" }, setSales);
    setStage("الأصناف");
    await get("/api/qararah365/sales", { from, to, group: "Item", measure: "Value" }, setItems);
    setStage("المخزون");
    await get("/api/qararah365/stock", { from, to, report: "Stock Balance" }, setStock);
    setStage("الذمم");
    await get("/api/qararah365/debts", { date: to }, setDebts);
    setStage("الربح الإجمالي");
    await get("/api/qararah365/profit", { from, to, group: "Item Code" }, setProfit);
    setStage("");
    setBusy(false);
  }, []);
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidPeriod) return;
    await loadReport(branch, from, to, String(new FormData(event.currentTarget).get("refresh") || "0"));
  }
  useEffect(() => {
    if (!autoRefresh || !snapshot) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadReport(snapshot.branch, snapshot.from, snapshot.to, "0");
    }, 15 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, snapshot, loadReport]);
  async function clearCache() {
    if (!window.confirm("مسح النسخ المؤقتة؟ يمكن جلبها مجدداً من ERPNext.")) return;
    try {
      const response = await fetch("/api/qararah365/cache", { method: "DELETE", headers: { "X-Qararah-Action": "clear-cache" } });
      if (!response.ok) throw new Error();
      setCacheMessage("تم مسح النسخ المؤقتة. جلب التقرير التالي سيعيد بناءها.");
    } catch { setCacheMessage("تعذر مسح النسخ المؤقتة."); }
  }
  async function retryProfit() {
    if (!snapshot || busy || retryingProfit) return;
    setRetryingProfit(true);
    setProfit({ data: null, error: "" });
    try {
      const response = await fetch("/api/qararah365/profit?" + new URLSearchParams({
        branch: snapshot.branch, from: snapshot.from, to: snapshot.to, group: "Item Code", refresh: "1",
      }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "تعذر جلب الربحية.");
      setProfit({ data: body, error: "" });
    } catch (error) {
      setProfit({ data: null, error: error instanceof Error ? error.message : "تعذر جلب الربحية." });
    } finally { setRetryingProfit(false); }
  }
  const salesTotal = sales.data?.rows.filter(r => !Number(r.indent) && r.entity).reduce((s, r) => s + (Number(r.total) || 0), 0);
  const topSales = sales.data?.rows.filter(r => !Number(r.indent) && r.entity)
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0))[0];
  const itemRows = (items.data?.rows ?? []).filter(r => !Number(r.indent) && r.entity)
    .sort((a, b) => (Number(b.total) || 0) - (Number(a.total) || 0));
  const invoiceRows = invoices.data?.rows ?? [];
  const stockRows = stock.data?.rows ?? [];
  const debtCurrencies = new Map<string, number>();
  for (const row of debts.data?.rows ?? []) debtCurrencies.set(row.currency || "عملة غير محددة", (debtCurrencies.get(row.currency || "عملة غير محددة") || 0) + row.balance);
  const points = [
    ...(sales.data && salesTotal !== undefined ? ["مبيعات الفترة " + reportNumber(salesTotal) + " بعملة الشركة."] : []),
    ...(items.data ? ["عدد الأصناف الظاهرة في تحليل المبيعات " + reportNumber(itemRows.length) + "."] : []),
    ...(invoices.data ? ["عدد فواتير البيع المعتمدة " + reportNumber(invoices.data.count) + "."] : []),
    ...(topSales ? ["أعلى مجموعة مبيعات معروضة " + topSales.entity + " بقيمة " + reportNumber(Number(topSales.total) || 0) + "."] : []),
    ...(stock.data ? ["صفوف المخزون ذات الرصيد السالب " + reportNumber(stockRows.filter(r => Number(r.bal_qty) < 0).length) + "."] : []),
    ...[...debtCurrencies].map(([currency, amount]) => "إجمالي الذمم " + reportNumber(amount) + " " + currency + "."),
    ...(debts.data ? ["عدد العملاء أصحاب الذمم " + reportNumber(debts.data.rows.length) + "."] : []),
    ...(debts.data?.agingAvailable ? ["عملاء لديهم استحقاق متأخر 30 يوماً فأكثر " +
      reportNumber(debts.data.rows.filter(r => r.aging.some(a => a.days >= 30 && a.amount > 0)).length) + "."] : []),
    ...(profit.data ? ["صفوف الربحية ذات الربح الإجمالي السالب " +
      reportNumber(profit.data.rows.filter(r => r.gross_profit != null && Number(r.gross_profit) < 0).length) + "."] : []),
    ...([["المبيعات", sales.data?._cache], ["الأصناف", items.data?._cache], ["الفواتير", invoices.data?._cache], ["المخزون", stock.data?._cache], ["الذمم", debts.data?._cache], ["الربحية", profit.data?._cache]] as const)
      .filter(([, cache]) => cache?.stale).map(([name]) => "بيانات " + name + " نسخة قديمة لتعذر التحديث."),
    ...(sales.error || items.error || invoices.error || stock.error || debts.error || profit.error ? ["بعض المصادر تعذر جلبها. راجع حالة كل قسم قبل اتخاذ القرار."] : []),
  ];
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تقرير المدير</h1></header>
    <form className="bi-filters" onSubmit={run}>
      <label>الفرع<select value={branch} disabled={busy} onChange={e => setBranch(e.target.value)}>
        {branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>من تاريخ<input type="date" required value={from} disabled={busy} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى تاريخ<input type="date" required value={to} disabled={busy} onChange={e => setTo(e.target.value)} /></label>
      <label><span><input type="checkbox" name="refresh" value="1" /> تحديث مباشر من ERPNext</span></label>
      <label><span><input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)} /> تحديث كل 15 دقيقة أثناء فتح الشاشة</span></label>
      <button disabled={busy || invalidPeriod || !branches.find(b => b.id === branch)?.configured}>{busy ? "جارٍ إعداد التقرير…" : "إعداد تقرير المدير"}</button>
      <button type="button" onClick={() => void clearCache()} disabled={busy}>مسح النسخ المؤقتة</button>
    </form>
    {busy && <p className="report-freshness" role="status">جارٍ جلب {stage || "التقرير"} من ERPNext… تظهر الأقسام تدريجياً.</p>}
    {invalidPeriod && <p className="bi-error">اختر فترة مرتبة لا تتجاوز سنة.</p>}
    {cacheMessage && <p role="status">{cacheMessage}</p>}
    {snapshot && <>
      <ReportBrief title="تقرير المدير" source={(branches.find(b => b.id === snapshot.branch)?.name || snapshot.branch) + " · ERPNext · " + snapshot.from + " إلى " + snapshot.to}
        date={snapshot.at} points={points} />
      <ReportPrintButtons disabled={busy || ![sales.data, items.data, invoices.data, stock.data, debts.data, profit.data].some(Boolean)} />
      <div className="report-detail">
        <h2>المبيعات</h2>{sales.error && <p className="bi-error">{sales.error}</p>}
        {sales.data && <><Freshness cache={sales.data._cache} fetchedAt={sales.data.fetchedAt} />
          <div className="bi-table"><table><thead><tr><th>المجموعة</th><th>القيمة</th></tr></thead>
            <tbody>{sales.data.rows.filter(r => !Number(r.indent) && r.entity).map((r, i) => <tr key={i}><td>{r.entity}</td><td>{reportNumber(Number(r.total) || 0)}</td></tr>)}</tbody></table></div></>}
        <h2>أعلى الأصناف مبيعاً</h2>{items.error && <p className="bi-error">{items.error}</p>}
        {items.data && <><Freshness cache={items.data._cache} fetchedAt={items.data.fetchedAt} />
          <p>عدد الأصناف في التقرير {reportNumber(itemRows.length)}. الجدول يعرض أعلى 20 صنفاً حسب القيمة.</p>
          <div className="bi-table"><table><thead><tr><th>الصنف</th><th>القيمة</th><th>الكمية</th></tr></thead>
            <tbody>{itemRows.slice(0, 20).map((r, i) => <tr key={i}><td>{r.entity}</td><td>{reportNumber(Number(r.total) || 0)}</td><td>{r.sales_quantity == null ? "—" : reportNumber(Number(r.sales_quantity) || 0)}</td></tr>)}</tbody></table></div></>}
        <h2>الفواتير المباعة</h2>{invoices.error && <p className="bi-error">{invoices.error}</p>}
        {invoices.data && <><Freshness cache={invoices.data._cache} fetchedAt={invoices.data.fetchedAt} />
          <p>عدد فواتير البيع المعتمدة {reportNumber(invoices.data.count)}. الجدول يعرض أحدث 30 فاتورة، والمرتجعات منفصلة عن هذا العدد.</p>
          <div className="bi-table"><table><thead><tr><th>الفاتورة</th><th>التاريخ</th><th>العميل</th><th>المبلغ</th><th>العملة</th></tr></thead>
            <tbody>{invoiceRows.map(r => <tr key={r.name}><td>{r.name}</td><td>{r.posting_date}</td><td>{r.customer}</td>
              <td>{reportNumber(Number(r.grand_total) || 0)}</td><td>{r.currency}</td></tr>)}</tbody></table></div></>}
        <h2>المخزون</h2>{stock.error && <p className="bi-error">{stock.error}</p>}
        {stock.data && <><Freshness cache={stock.data._cache} fetchedAt={stock.data.fetchedAt} />
          <p>صفوف الأصناف دون حركة بالفترة المحددة {reportNumber(stockRows.filter(r => Number(r.bal_qty) > 0 && !Number(r.in_qty) && !Number(r.out_qty)).length)}.</p></>}
        <h2>الذمم</h2>{debts.error && <p className="bi-error">{debts.error}</p>}
        {debts.data && <><Freshness cache={debts.data._cache} fetchedAt={debts.data.fetchedAt} />
          <div className="bi-table"><table><thead><tr><th>العميل</th><th>المجموعة</th><th>الرصيد</th><th>العملة</th></tr></thead>
            <tbody>{[...debts.data.rows].sort((a, b) => b.balance - a.balance).map(r => <tr key={r.id}><td>{r.name}</td><td>{r.group}</td><td>{reportNumber(r.balance)}</td><td>{r.currency}</td></tr>)}</tbody></table></div></>}
        <h2>الربحية</h2>{profit.error && <div className="bi-error"><p>{profit.error}</p>
          <button type="button" disabled={busy || retryingProfit} onClick={() => void retryProfit()}>
            {retryingProfit ? "جارٍ إعادة المحاولة…" : "إعادة محاولة الربحية فقط"}</button></div>}
        {profit.data && <><Freshness cache={profit.data._cache} fetchedAt={profit.data.fetchedAt} />
          <div className="bi-table"><table><thead><tr><th>الصنف</th><th>الربح الإجمالي</th><th>العملة</th></tr></thead>
            <tbody>{profit.data.rows.map((r, i) => <tr key={i}><td>{r.item_code ?? "—"}</td><td>{r.gross_profit == null ? "—" : reportNumber(Number(r.gross_profit))}</td><td>{r.currency ?? "غير محددة"}</td></tr>)}</tbody></table></div></>}
      </div>
    </>}
  </main>;
}
