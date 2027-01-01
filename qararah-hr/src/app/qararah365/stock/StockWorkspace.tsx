"use client";

import { flushSync } from "react-dom";
import { useEffect, useState, type FormEvent } from "react";
import { combineBalances, priceKey, reviewBalance } from "@/lib/stock-review";
import type { StockResult, StockRow } from "@/lib/erpnext-stock";
import { itemCategory, itemUnit } from "@/lib/sales-analysis";
import { stockSearch } from "@/lib/stock-search";
import { Freshness, ReportBrief, ReportPrintButtons, reportSourceLabel, type CacheInfo } from "../ReportPresentation";
import StockComparison from "./StockComparison";
import StockTransferSuggestions from "./StockTransferSuggestions";
import { PriceCells, priceHeaders, priceValues, useInvoicePrices } from "./InvoicePrices";

type Loaded = StockResult & { _cache?: CacheInfo };
const pageSize = 25;
const localDate = (daysAgo = 0) => new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
}).format(Date.now() - daysAgo * 86400000);
const reports = [["Stock Balance", "رصيد المخزون"], ["Stock Ageing", "أعمار المخزون"], ["Stock Ledger", "حركات المخزون"]];
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

export default function StockWorkspace({ branches }: { branches: { id: string; name: string; configured: boolean }[] }) {
  const [branch, setBranch] = useState("all");
  const [report, setReport] = useState("Stock Balance");
  const [from, setFrom] = useState(() => localDate(90));
  const [to, setTo] = useState(() => localDate());
  const [warehouse, setWarehouse] = useState("");
  const [item, setItem] = useState("");
  const [search, setSearch] = useState("");
  const [loadedWarehouse, setLoadedWarehouse] = useState("");
  const [category, setCategory] = useState("الكل");
  const [movement, setMovement] = useState("all");
  const [minimum, setMinimum] = useState(0);
  const [velocity, setVelocity] = useState<Record<string, number> | null>(null);
  const [result, setResult] = useState<Loaded | null>(null);
  const [sources, setSources] = useState<Pick<Loaded, "branch" | "_cache" | "fetchedAt">[]>([]);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [progress, setProgress] = useState("");
  const [analysis, setAnalysis] = useState("off");
  const [page, setPage] = useState(0);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const start = () => flushSync(() => setPrinting(true));
    const end = () => setPrinting(false);
    window.addEventListener("beforeprint", start);
    window.addEventListener("afterprint", end);
    return () => {
      window.removeEventListener("beforeprint", start);
      window.removeEventListener("afterprint", end);
    };
  }, []);
  const [force, setForce] = useState(false);
  const [visibleFields, setVisibleFields] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState({ branch, report, from, to, item });
  const [showAllPrices, setShowAllPrices] = useState(false);
  const columns = (result?.columns ?? []).filter(column => visibleFields.includes(column.fieldname));
  const combined = snapshot.branch === "all";
  const warehouseLabel = (row: StockRow) => (combined ? row._branch + " · " : "") + String(row.warehouse || "غير محدد");
  const matches = stockSearch(search, "");
  // The same SKU may be described differently in another branch.
  const matchedCodes = combined && search.trim()
    ? new Set(result?.rows.filter(matches).map(row => String(row.item_code))) : null;
  const warehouseNames = [...new Set((result?.rows ?? []).map(row => row.warehouse ? warehouseLabel(row) : "").filter(Boolean))];
  const filtered = (result?.rows ?? []).filter(row => {
    if (loadedWarehouse && loadedWarehouse !== warehouseLabel(row)) return false;
    if (matchedCodes ? !matchedCodes.has(String(row.item_code)) : !matches(row)) return false;
    const code = { entity: row.item_code, stock_uom: row.stock_uom };
    const categoryMatches = category === "الكل" || itemCategory(code) === category;
    const balance = Number(row.bal_qty);
    const matchesMovement = movement === "all" ||
      (movement === "stagnant" && balance > 0 && !Number(row.in_qty) && !Number(row.out_qty)) ||
      (movement === "low" && balance <= minimum) || (movement === "negative" && balance < 0);
    return snapshot.report !== "Stock Balance" || (categoryMatches && matchesMovement);
  });
  const lookup = Boolean(search.trim() || loadedWarehouse || snapshot.item);
  const balanceReport = snapshot.report === "Stock Balance";
  const analyze = balanceReport && analysis !== "off";
  const showPrices = balanceReport && (lookup || showAllPrices || analyze);
  const branchOf = (row: StockRow) => String(row._branchId ?? snapshot.branch);
  const invoices = useInvoicePrices(snapshot.to, showPrices ? filtered.filter(row => row.item_code != null)
    .map(row => ({ branch: branchOf(row), code: String(row.item_code) })) : []);
  const pricesFor = (row: StockRow) => invoices.prices.get(priceKey(branchOf(row), String(row.item_code)));
  const review = reviewBalance(showPrices ? filtered : [], snapshot.to, pricesFor);
  const stale = new Set(review.stale);
  const comparing = balanceReport && Boolean(search.trim() || snapshot.item.trim());
  const rows = !analyze ? filtered : analysis === "stale" ? review.stale : analysis === "never" ? review.never : filtered;
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = printing ? rows : rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const partial = unavailable.length > 0 || sources.some(source => source._cache?.stale || source._cache?.source === "drive");
  const incomplete = partial || review.failed > 0 || review.missingValue > 0;
  const staleValue = review.pending ? "جارٍ الحساب…" : number.format(review.value) + " د.ل" + (incomplete ? " (جزئي)" : "");
  const sourceLabel = combined ? "أقدم قراءة من " + sources.length + " فروع" + (partial ? " · بيانات جزئية أو سابقة" : "") : reportSourceLabel(result?._cache);
  const scope = analyze ? (analysis === "never" ? "بدون فاتورة بيع سابقة" : analysis === "stale" ? "أكثر من 120 يوماً دون بيع" : "تحليل الركود") : "";
  const priceColumns = showPrices && priceHeaders.map(label => <th key={label}>{label}</th>);
  async function load(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setResult(null); setVelocity(null);
    invoices.reset(); setShowAllPrices(false);
    setSources([]); setUnavailable([]); setPage(0);
    const targets = branches.filter(b => branch === "all" || b.id === branch);
    const parts: { id: string; data: Loaded }[] = [];
    const skipped: string[] = [];
    try {
      for (const target of targets) {
        if (!target.configured) { skipped.push(target.name); continue; }
        setProgress(target.name);
        try {
          const response = await fetch("/api/qararah365/stock?" + new URLSearchParams({
            branch: target.id, report, from, to, warehouse, item, refresh: force ? "1" : "0",
          }), { cache: "no-store" });
          const data = await response.json();
          if (!response.ok || !Array.isArray(data.rows) || !Array.isArray(data.columns))
            throw new Error(data.error || "تعذر جلب المخزون.");
          parts.push({ id: target.id, data });
        } catch (cause) {
          if (branch !== "all") throw cause;
          skipped.push(target.name);
        }
      }
      if (!parts.length) throw new Error("تعذّر جلب المخزون من الفروع المحددة.");
      setSources(parts.map(({ data: { branch, _cache, fetchedAt } }) => ({ branch, _cache, fetchedAt })));
      setUnavailable(skipped);
      const data = branch === "all" ? combineBalances(parts) : parts[0].data;
      const preferred = ["_branch", "item_code", "item_name", "item_group", "warehouse", "stock_uom", "bal_qty", "bal_val", "in_qty", "out_qty", "reserved_stock"];
      const selected = report === "Stock Balance" ? data.columns.filter((c: { fieldname: string }) => preferred.includes(c.fieldname)) : data.columns;
      setVisibleFields((selected.length ? selected : data.columns).map((c: { fieldname: string }) => c.fieldname));
      setResult(data); setSnapshot({ branch, report, from, to, item });
      if (report !== "Stock Balance") setSearch("");
      setLoadedWarehouse(""); setMovement("all"); setCategory("الكل"); setAnalysis("off");
      setForce(false);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر جلب المخزون."); }
    finally { setBusy(false); setProgress(""); }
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
    const name = warehouseLabel(row);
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
          ...(showPrices ? priceValues(pricesFor(row)) : []),
          ...(velocity ? [velocity[String(row.item_code)] ?? 0, coverage(row) ?? ""] : [])]);
      }
      if (combined || partial || analyze) {
        const info = workbook.addWorksheet("نطاق التقرير", { views: [{ rightToLeft: true }] });
        info.addRow([result.branch, snapshot.to, scope]);
        info.addRow(["الفروع غير المتاحة", unavailable.join("، ")]);
        for (const source of sources) info.addRow([source.branch, reportSourceLabel(source._cache), source.fetchedAt]);
        if (analyze) info.addRow(["قيمة الراكد ضمن البحث لأكثر من 120 يوماً", staleValue]);
        info.columns.forEach(column => { column.width = 55; });
      }
      sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
      sheet.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
      sheet.columns.forEach(column => { column.width = 22; });
      const url = URL.createObjectURL(new Blob([new Uint8Array(await workbook.xlsx.writeBuffer())]));
      const link = document.createElement("a"); link.href = url; link.download = "Qararah-Stock.xlsx"; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel."); }
  }
  return <main className="bi-page page-content stock-page" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>تحليل المخزون</h1></header>
    <form className="bi-filters" onSubmit={load}>
      <label>الفرع<select value={branch} onChange={e => setBranch(e.target.value)}>{report === "Stock Balance" && <option value="all">جميع الفروع</option>}{branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>التقرير<select value={report} onChange={e => { setReport(e.target.value); if (e.target.value === "Stock Balance") setBranch("all"); else if (branch === "all") setBranch(branches.find(b => b.configured)?.id ?? ""); }}>{reports.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label>من<input type="date" required value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>إلى<input type="date" required value={to} onChange={e => setTo(e.target.value)} /></label>
      <label>المستودع<input value={warehouse} placeholder="كل المستودعات" onChange={e => setWarehouse(e.target.value)} /></label>
      {report === "Stock Balance" && !result && <label>البحث باسم الصنف أو الكود
        <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="كل الأصناف" />
      </label>}
      <label>كود الصنف المطابق (اختياري)<input value={item} placeholder="كل الأصناف" onChange={e => setItem(e.target.value)} /></label>
      <label><span><input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> تحديث مباشر</span></label>
      <button disabled={busy || !branches.some(b => (branch === "all" || b.id === branch) && b.configured)}>{busy ? "جارٍ الجلب… " + progress : "جلب التقرير"}</button>
    </form>
    {error && <p role="alert" className="bi-error">{error}</p>}
    {result && <>
      {combined ? <details><summary>مصادر البيانات · {sources.length} من {branches.length} فروع</summary>
        {sources.map((source, i) => <div key={i}>{source.branch}<Freshness cache={source._cache} fetchedAt={source.fetchedAt} /></div>)}
      </details> : <Freshness cache={result._cache} fetchedAt={result.fetchedAt} />}
      {partial && <p role="alert" className="bi-error">النتائج والقيم جزئية أو من نسخة سابقة.
        {unavailable.length > 0 && " فروع غير متاحة أو غير مهيأة — " + unavailable.join("، ")}</p>}
      <section className="stock-lookup" aria-label="البحث في الأصناف المحمّلة">
        <div className="stock-search" onChange={() => setPage(0)}>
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
          {balanceReport && <label>آخر بيع في الفرع
            <select value={analysis} onChange={e => setAnalysis(e.target.value)}>
              <option value="off">بدون تحليل</option>
              <option value="summary">الكل مع حساب قيمة الراكد</option>
              <option value="stale">لم يُبع منذ أكثر من 120 يوماً</option>
              <option value="never">لا توجد فاتورة بيع سابقة</option>
            </select>
          </label>}
          {(search || loadedWarehouse) && <button type="button" onClick={() => { setSearch(""); setLoadedWarehouse(""); setPage(0); }}>مسح البحث</button>}
        </div>
        <p role="status">{analyze && review.pending ? "جارٍ فحص المبيعات · متبقٍ " + review.pending + " صف" : rows.length ? `${result.branch} · ${number.format(rows.length)} من ${number.format(result.rows.length)} صف`
          : "لا توجد نتائج مطابقة. راجع البحث وفلاتر التقرير."}</p>
        {snapshot.report === "Stock Balance" && filtered.length > 0 && !lookup && !analyze &&
          <label><input type="checkbox" checked={showAllPrices} onChange={e => setShowAllPrices(e.target.checked)} /> عرض أسعار الفواتير لكل النتائج</label>}
        {showPrices && filtered.length > 0 && <p>أسعار الوحدة بعملة الفاتورة في الفرع حتى {snapshot.to}، لجميع المستودعات وبدون المرتجعات.
          {invoices.loading && " جارٍ جلب الأسعار…"}
          {invoices.failed && <button type="button" onClick={invoices.retry}>إعادة جلب الأسعار المتعذرة</button>}
        </p>}
        {analyze && <p>نحسب الرصيد الموجب بتكلفة المخزون حسب آخر بيع بالفرع حتى {snapshot.to}، بصرف النظر عن بداية الفترة.
          بدون فاتورة سابقة · {review.never.length} صف خارج قيمة الراكد.</p>}
        {analyze && (review.failed > 0 || review.missingValue > 0) && <p role="alert">مستبعد من القيمة · تعذّر التحقق من البيع في {review.failed} صف، والتكلفة غير متاحة في {review.missingValue} صف.</p>}
        {comparing && rows.length > 0 && <StockComparison key={search} rows={rows} branch={result.branch}
          pricesFor={pricesFor} stale={stale} partial={partial || (analyze && (review.pending > 0 || review.failed > 0))} />}
        {rows.length > 0 && <a href="#stock-results">عرض النتائج ↓</a>}
      </section>
      <ReportBrief title="تحليل المخزون" source={[result.branch, scope, sourceLabel, snapshot.to].filter(Boolean).join(" · ")} date={result.fetchedAt}
        points={snapshot.report === "Stock Balance" ? [
          ...(analyze ? ["قيمة الراكد لأكثر من 120 يوماً ضمن البحث · " + staleValue] : []),
          "عدد صفوف الأصناف المعروضة " + number.format(rows.length) + ".",
          "صفوف برصيد سالب " + number.format(rows.filter(r => Number(r.bal_qty) < 0).length) + ".",
          "صفوف برصيد موجب دون حركة خلال الفترة " + number.format(rows.filter(r => Number(r.bal_qty) > 0 && !Number(r.in_qty) && !Number(r.out_qty)).length) + ".",
        ] : ["عدد صفوف التقرير " + number.format(rows.length) + "."]} />
      <div className="bi-summary">{result.branch} · {snapshot.from} — {snapshot.to} · {rows.length} صف</div>
      {snapshot.report === "Stock Balance" && <>
        <div className="bi-cards"><article><span>قيمة الرصيد المعروض</span><strong>{number.format(rows.reduce((sum, r) => sum + (Number(r.bal_val) || 0), 0))} د.ل</strong></article>
          {analyze && <article className="stock-stale"><span>قيمة الراكد ضمن البحث · أكثر من 120 يوماً</span>
            <strong>{staleValue}</strong><span>{review.stale.length} صف راكد</span></article>}
        </div>
        {!comparing && warehouses.size > 0 && <details><summary>مقارنة المستودعات</summary>
          <div className="bi-table"><table><thead><tr><th>المستودع</th><th>عدد صفوف الأصناف</th><th>قيمة الرصيد د.ل</th></tr></thead>
            <tbody>{[...warehouses].map(([name, entry]) => <tr key={name}><td>{name}</td><td>{entry.items}</td><td>{number.format(entry.value)}</td></tr>)}</tbody>
          </table></div>
        </details>}
        <div className="bi-tools" onChange={() => setPage(0)}>
          <label>التصنيف<select value={category} onChange={e => setCategory(e.target.value)}>{["الكل", "جملة", "قص مخصوص", "خدمات", "غير مصنف"].map(c => <option key={c}>{c}</option>)}</select></label>
          <label>الحركة<select value={movement} onChange={e => setMovement(e.target.value)}><option value="all">الكل</option><option value="stagnant">دون وارد أو صادر بالفترة</option><option value="low">رصيد منخفض</option><option value="negative">رصيد سالب</option></select></label>
          <label>حد الرصيد<input type="number" value={minimum} onChange={e => setMinimum(Number(e.target.value))} /></label>
          {!combined && <button disabled={busy} onClick={() => void loadVelocity()}>تحليل سرعة البيع والتغطية</button>}
        </div>
        <p>الكميات معروضة بوحداتها الأصلية، ومنها المتر الطولي والمربع.</p>
        {velocity && <p>التغطية تستخدم مبيعات الصنف في الشركة خلال الفترة ومخزون المستودع المعروض. مبيعات الصنف تشمل جميع مستودعات الشركة.</p>}
        {!combined && !analyze && !search.trim() && !loadedWarehouse && <StockTransferSuggestions key={result.fetchedAt} stock={result} branches={branches} branch={snapshot.branch} from={snapshot.from} to={snapshot.to} />}
      </>}
      <details className="bi-tools"><summary>اختيار أعمدة التقرير</summary>{result.columns.map(c => <label key={c.fieldname}><input type="checkbox" disabled={c.fieldname === "_branch"} checked={visibleFields.includes(c.fieldname)} onChange={e => setVisibleFields(current => e.target.checked ? [...current, c.fieldname] : current.filter(f => f !== c.fieldname))} />{c.label}</label>)}</details>
      <div className="bi-tools"><button disabled={invoices.loading} onClick={() => void excel()}>تصدير Excel</button></div>
      <ReportPrintButtons disabled={invoices.loading} />
      <section id="stock-results" aria-label="نتائج المخزون">
      {lastPage > 0 && <nav className="bi-tools stock-pages" aria-label="صفحات المخزون">
        <button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>السابق</button>
        <span>{currentPage + 1} من {lastPage + 1}</span>
        <button disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>التالي</button>
      </nav>}
      <div className="report-detail">
      <div className="bi-table report-responsive"><table aria-label="تفاصيل المخزون"><thead><tr>{columns.map(c => <th key={c.fieldname}>{c.label}</th>)}
        {snapshot.report === "Stock Balance" && <><th>التصنيف</th><th>الوحدة</th></>}
        {priceColumns}
        {velocity && <><th>كمية مباعة بالشركة</th><th>تغطية بالأيام</th></>}
      </tr></thead><tbody>{visible.map((row, index) => <tr key={index} className={stale.has(row) ? "unsold" : undefined}>
        {columns.map(c => <td key={c.fieldname} data-field={c.fieldname} data-label={c.label}>{typeof row[c.fieldname] === "number" ? number.format(row[c.fieldname] as number) : row[c.fieldname] ?? "—"}</td>)}
        {snapshot.report === "Stock Balance" && <><td data-label="التصنيف">{itemCategory({ entity: row.item_code })}</td><td data-label="الوحدة">{itemUnit(row)}</td></>}
        {showPrices && <PriceCells prices={pricesFor(row)} />}
        {velocity && <><td data-label="كمية مباعة بالشركة">{number.format(velocity[String(row.item_code)] ?? 0)}</td><td data-label="التغطية بالأيام">{coverage(row) === null ? "—" : number.format(coverage(row)!)}</td></>}
      </tr>)}</tbody></table></div>
      </div>
      </section>
    </>}
  </main>;
}
