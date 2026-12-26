"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { calculateReplacement } from "@/lib/qararah-exchange";
import { itemCategory } from "@/lib/sales-analysis";
import { ReportBrief, ReportPrintButtons, reportNumber } from "../ReportPresentation";

type Rate = { id: string; rate_date: string; usd_lyd: number; source: string; created_at: string };
type Item = { code: string; name: string; group: string; unit: string; qty: number; value: number;
  cost: { usd: number; date: string; invoice: string } | null };
type Inputs = { items: Item[]; invoicesChecked: number; branch: string; rate: Rate };
const format = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 });

export default function PricingWorkspace({ branches, canManage }: { canManage: boolean; branches: { id: string; name: string; configured: boolean }[] }) {
  const [rates, setRates] = useState<Rate[]>([]);
  const [today, setToday] = useState("");
  const [rateInput, setRateInput] = useState("");
  const [source, setSource] = useState("");
  const [notes, setNotes] = useState("");
  const [branch, setBranch] = useState("holding");
  const [data, setData] = useState<Inputs | null>(null);
  const [wholesale, setWholesale] = useState(15);
  const [retail, setRetail] = useState(10);
  const [mode, setMode] = useState<"markup" | "margin">("markup");
  const [search, setSearch] = useState("");
  const [actualSales, setActualSales] = useState<Record<string, number> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const current = rates.find(r => r.rate_date === today);
  const currentId = current?.id;
  const branchConfigured = Boolean(branches.find(b => b.id === branch)?.configured);

  const loadRates = useCallback(async () => {
    const response = await fetch("/api/qararah365/exchange", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    setRates(body.rows); setToday(body.today);
    return body.rows as Rate[];
  }, []);
  useEffect(() => {
    const refresh = () => { void loadRates().catch(e => setError(e.message || "تعذر قراءة سعر الصرف.")); };
    refresh();
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [loadRates]);

  async function saveRate(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/qararah365/exchange", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rate: Number(rateInput), source, notes }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      await loadRates(); setData(null); setRateInput(""); setNotes("");
      setMessage("تم حفظ سعر اليوم. يجري تحديث الدراسة بالسعر الجديد.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر الحفظ."); }
    finally { setBusy(false); }
  }
  const loadPricing = useCallback(async () => {
    setBusy(true); setError(""); setMessage(""); setData(null); setActualSales(null);
    try {
      const response = await fetch("/api/qararah365/pricing?" + new URLSearchParams({ branch }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setData(body);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر جلب الدراسة."); }
    finally { setBusy(false); }
  }, [branch]);
  async function compareActualSales() {
    setBusy(true); setError("");
    try {
      const end = new Date(today + "T00:00:00Z");
      const start = new Date(end.getTime() - 29 * 86400000).toISOString().slice(0, 10);
      const response = await fetch("/api/qararah365/profit?" + new URLSearchParams({ branch, from: start, to: today, group: "Item Code" }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || body._cache?.stale || !Array.isArray(body.rows)) throw new Error();
      const values: Record<string, number> = {};
      for (const row of body.rows) {
        if (row.item_code && row.currency === "LYD" && Number(row.qty) > 0 && Number(row.selling_amount) > 0)
          values[String(row.item_code)] = Number(row.selling_amount) / Number(row.qty);
      }
      setActualSales(values);
    } catch { setError("تعذر جلب متوسط البيع الفعلي بعملة الدينار."); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (currentId && branchConfigured) void loadPricing();
  }, [currentId, branchConfigured, loadPricing]);
  const rows = (data?.items ?? []).filter(i => (i.code + " " + i.name + " " + i.group).toLowerCase().includes(search.toLowerCase()));
  function figures(item: Item) {
    if (!item.cost || !data) return null;
    const first = calculateReplacement(item.cost.usd, Number(data.rate.usd_lyd), wholesale, mode);
    const second = first && calculateReplacement(first.price, 1, retail, mode);
    return first && second ? { cost: first.cost, wholesale: first.price, retail: second.price } : null;
  }
  async function exportExcel() {
    try {
      const Excel = (await import("exceljs")).default;
      const book = new Excel.Workbook();
      const sheet = book.addWorksheet("دراسة التسعير", { views: [{ rightToLeft: true }] });
      sheet.addRow(["الصنف", "الاسم", "الوحدة", "الكمية", "القيمة الدفترية", "تكلفة USD", "فاتورة المصدر", "تاريخها", "سعر الصرف", "تكلفة التعويض", "جملة مقترحة", "بيع فرع مقترح", ...(actualSales ? ["متوسط البيع الفعلي", "مقارنة التعويض"] : [])]);
      for (const item of rows) {
        const f = figures(item);
        sheet.addRow([item.code, item.name, item.unit, item.qty, item.value, item.cost?.usd ?? "", item.cost?.invoice ?? "",
          item.cost?.date ?? "", data?.rate.usd_lyd ?? "", f?.cost ?? "", f?.wholesale ?? "", f?.retail ?? "",
          ...(actualSales ? [actualSales[item.code] ?? "", !f || actualSales[item.code] == null ? "" : actualSales[item.code] < f.cost ? "أقل من التعويض" : "يغطي التعويض"] : [])]);
      }
      sheet.getRow(1).font = { bold: true }; sheet.columns.forEach(c => { c.width = 22; });
      const url = URL.createObjectURL(new Blob([new Uint8Array(await book.xlsx.writeBuffer())]));
      const a = document.createElement("a"); a.href = url; a.download = "Qararah-Pricing.xlsx"; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch { setError("تعذر تصدير Excel."); }
  }
  return <main className="bi-page page-content" dir="rtl">
    <header><p className="bi-eyebrow">قرارة 365 — ذكاء الأعمال</p><h1>محاكاة تسعير البضاعة</h1></header>
    <section className="bi-cards"><article><span>سعر الدولار المسجل اليوم</span><strong>{current ? format.format(Number(current.usd_lyd)) + " د.ل" : "لم يسجل بعد"}</strong>{current && <small>{current.source} · {current.rate_date}</small>}</article></section>
    {canManage && <form className="bi-filters" onSubmit={saveRate}>
      <label>سعر الدولار بالدينار<input required type="number" min="0.000001" max="999.999999" step="0.000001" value={rateInput} onChange={e => setRateInput(e.target.value)} /></label>
      <label>مصدر السعر<input required maxLength={240} value={source} placeholder="مثلاً السعر الذي أكدته الإدارة المالية" onChange={e => setSource(e.target.value)} /></label>
      <label>ملاحظات<input maxLength={1000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
      <button disabled={busy}>حفظ سعر اليوم</button>
    </form>}
    {error && <p className="bi-error" role="alert">{error}</p>}{message && <p className="bi-summary">{message}</p>}
    <details className="bi-tools"><summary>سجل أسعار الصرف</summary><div className="bi-table"><table>
      <thead><tr><th>التاريخ</th><th>السعر</th><th>المصدر</th><th>وقت التسجيل</th></tr></thead>
      <tbody>{rates.map(r => <tr key={r.id}><td>{r.rate_date}</td><td>{format.format(Number(r.usd_lyd))}</td><td>{r.source}</td><td>{r.created_at}</td></tr>)}</tbody>
    </table></div></details>
    <h2>دراسة الأسعار</h2>
    <div className="bi-filters">
      <label>الشركة أو الفرع<select disabled={busy} value={branch} onChange={e => { setBranch(e.target.value); setData(null); }}>
        {branches.map(b => <option key={b.id} value={b.id} disabled={!b.configured}>{b.name}</option>)}</select></label>
      <label>طريقة النسبة<select value={mode} onChange={e => setMode(e.target.value as "markup" | "margin")}>
        <option value="markup">زيادة على التكلفة</option><option value="margin">هامش من سعر البيع</option></select></label>
      <label>نسبة القابضة ٪<input type="number" min="0" value={wholesale} onChange={e => setWholesale(Math.max(0, Number(e.target.value)))} /></label>
      <label>نسبة الفرع ٪<input type="number" min="0" value={retail} onChange={e => setRetail(Math.max(0, Number(e.target.value)))} /></label>
      <button disabled={busy || !current || !branches.find(b => b.id === branch)?.configured} onClick={() => void loadPricing()}>{busy ? "جارٍ الجلب…" : "جلب دراسة التسعير"}</button>
    </div>
    {mode === "margin" && (wholesale >= 100 || retail >= 100) && <p className="bi-error">هامش الربح يجب أن يكون أقل من 100٪.</p>}
    {data && current && data.rate.rate_date === today && <>
      <p className="bi-summary">{data.branch} · سعر الصرف {format.format(Number(data.rate.usd_lyd))} · فواتير القابضة المفحوصة {data.invoicesChecked}</p>
      <p>التكلفة من آخر فاتورة دولار مطابقة ضمن آخر 100 فاتورة بالدولار للقابضة. سعر الفرع المقترح يفترض الشراء بسعر الجملة المقترح. الشحن والجمارك غير مضافة تلقائياً.</p>
      <ReportBrief title="محاكاة التسعير" source={data.branch + " · فواتير القابضة · " + today} date={today}
        points={[
          "سعر الصرف المستخدم " + reportNumber(Number(data.rate.usd_lyd)) + " د.ل للدولار.",
          "أصناف لها تكلفة دولار مطابقة " + reportNumber(rows.filter(i => i.cost).length) + " من " + reportNumber(rows.length) + ".",
          "نسبة القابضة " + reportNumber(wholesale) + "٪ · نسبة الفرع " + reportNumber(retail) + "٪ · " + (mode === "markup" ? "زيادة على التكلفة." : "هامش من سعر البيع."),
        ]} />
      <div className="bi-tools"><label>بحث<input type="search" value={search} onChange={e => setSearch(e.target.value)} /></label>
        <button disabled={busy} onClick={() => void compareActualSales()}>مقارنة متوسط البيع لآخر 30 يوماً</button>
        <button onClick={() => void exportExcel()}>تصدير Excel</button></div>
      {actualSales && <p>المقارنة تستخدم متوسط البيع المسجل بالدينار خلال آخر 30 يوماً. تحقق من تطابق وحدة القياس قبل اعتماد النتيجة.</p>}
      <ReportPrintButtons />
      <div className="bi-table report-detail"><table><thead><tr>{["الصنف", "الاسم", "الوحدة", "الكمية", "القيمة الدفترية", "تكلفة USD", "فاتورة المصدر", "تاريخها", "تكلفة التعويض", "جملة مقترحة", "بيع فرع مقترح", ...(actualSales ? ["متوسط البيع الفعلي", "مقارنة التعويض"] : [])].map(t => <th key={t}>{t}</th>)}</tr></thead>
        <tbody>{rows.map(item => { const f = figures(item); return <tr key={item.code}>
          <td>{item.code}</td><td>{item.name}</td><td>{item.unit}</td><td>{format.format(item.qty)}</td><td>{format.format(item.value)}</td>
          <td>{item.cost ? format.format(item.cost.usd) : "تكلفة غير متاحة"}</td><td>{item.cost?.invoice ?? "—"}</td><td>{item.cost?.date ?? "—"}</td>
          <td>{f ? format.format(f.cost) : "—"}</td><td>{f ? format.format(f.wholesale) : "—"}</td><td>{f ? format.format(f.retail) : "—"}</td>
          {actualSales && <><td>{actualSales[item.code] == null ? "—" : format.format(actualSales[item.code])}</td>
            <td>{!f || actualSales[item.code] == null ? "غير متاح" : actualSales[item.code] < f.cost ? "أقل من التعويض" : "يغطي التعويض"}</td></>}
        </tr>; })}</tbody></table></div>
    </>}
  </main>;
}
