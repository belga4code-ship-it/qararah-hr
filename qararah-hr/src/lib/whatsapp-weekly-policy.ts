import type { CustomerGroupCollectionsReport } from "./erpnext-group-collections";

export type WeeklyRange = { from: string; to: string };
const dateAt = (date: string, days: number) => {
  const parsed = new Date(`${date}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date)
    throw new Error("تاريخ التقرير الأسبوعي غير صالح.");
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
};
export function previousWeeks(saturday: string): { current: WeeklyRange; previous: WeeklyRange } {
  if (new Date(`${saturday}T12:00:00Z`).getUTCDay() !== 6) throw new Error("التقرير الأسبوعي يُعد يوم السبت.");
  return { current: { from: dateAt(saturday, -7), to: dateAt(saturday, -2) },
    previous: { from: dateAt(saturday, -14), to: dateAt(saturday, -9) } };
}
type Totals = { invoiced: number; receipts: number | null; debt: number };
export function weeklyTotals(report: CustomerGroupCollectionsReport) {
  const totals = new Map<string, Totals>();
  for (const row of report.rows) {
    const currency = row.currency;
    const value = totals.get(currency) || { invoiced: 0, receipts: report.receiptsAvailable ? 0 : null, debt: 0 };
    value.invoiced += row.totalInvoiced; value.debt += row.closingDebt;
    value.receipts = value.receipts === null || row.totalCashReceived === null ? null : value.receipts + row.totalCashReceived;
    totals.set(currency, value);
  }
  return totals;
}
const number = (value: number | null | undefined) => value == null ? "غير متاح" :
  new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(Math.trunc(value));
export function formatWeeklyBranch(branch: string, dates: { current: WeeklyRange; previous: WeeklyRange },
  current: CustomerGroupCollectionsReport | null, previous: CustomerGroupCollectionsReport | null) {
  const lines = [`📊 ${branch}`, `الأسبوع: ${dates.current.from} إلى ${dates.current.to}`,
    `الأسبوع السابق: ${dates.previous.from} إلى ${dates.previous.to}`];
  if (!current || !previous) lines.push(`البيانات غير مكتملة: ${!current ? "الأسبوع الحالي غير متاح" : ""}${!current && !previous ? "، " : ""}${!previous ? "الأسبوع السابق غير متاح" : ""}.`);
  const now = current ? weeklyTotals(current) : new Map<string, Totals>();
  const old = previous ? weeklyTotals(previous) : new Map<string, Totals>();
  const units = [...new Set([...now.keys(), ...old.keys()])].sort();
  for (const unit of units) {
    const a = now.get(unit), b = old.get(unit);
    lines.push(`\n${unit}`, `المبيعات المفوترة: ${number(a?.invoiced)} | السابق: ${number(b?.invoiced)}`,
      `إيصالات القبض: ${number(a?.receipts)} | السابق: ${number(b?.receipts)}`,
      `المديونية بنهاية الأسبوع: ${number(a?.debt)} | السابق: ${number(b?.debt)}`);
    for (const [label, x, y] of [["المبيعات", a?.invoiced, b?.invoiced], ["التحصيل", a?.receipts, b?.receipts], ["المديونية", a?.debt, b?.debt]] as const)
      if (x != null && y != null) {
        const difference = x - y;
        const magnitude = Math.abs(difference);
        const change = difference === 0 ? "بدون تغير" : `${difference > 0 ? "زيادة" : "انخفاض"} ${magnitude < 1 ? "أقل من 1" : number(magnitude)}`;
        const percent = y > 0 ? magnitude / y * 100 : null;
        lines.push(`${label}: ${change}${percent !== null ? ` (${percent > 0 && percent < 1 ? "أقل من 1" : number(percent)}%)` : ""}`);
      }
  }
  if (!units.length) lines.push("لا توجد بيانات مالية مؤكدة للفترتين.");
  lines.push("الجمعة خارج الفترة. المديونية رصيد بنهاية الخميس وتشمل أرصدة سابقة؛ التحصيل هو إيصالات قبض العملاء وقد يشمل دفعات مقدمة.",
    "المبالغ دون كسور، ولا تُجمع العملات المختلفة.");
  for (const warning of new Set([...(current?.warnings || []), ...(previous?.warnings || [])])) lines.push(`تنبيه: ${warning}`);
  return lines.join("\n");
}
