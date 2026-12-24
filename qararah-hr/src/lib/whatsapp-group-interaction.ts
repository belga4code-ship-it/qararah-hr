import type { CustomerGroupCollectionsReport } from "./erpnext-group-collections";
import type { ReportExport } from "./whatsapp-report-export";
import type { CustomerCollectionDetail } from "./customer-group-detail";

export type ReportContext = { sender: string; command_phrase: string; branch_id: string;
  from_date: string; as_of: string; groups: { group: string; currency: string }[]; expires_at: string };
export type GroupInteraction = { kind: "details"; index: number } | { kind: "compare"; index?: number };
export function parseGroupInteraction(text: string): GroupInteraction | null {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  const value = text.normalize("NFKC").replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10)).replace(/\s+/g, " ").trim();
  const detail = /^تفاصيل (?:المجموعة )?(\d{1,3})$/.exec(value);
  if (detail) return { kind: "details", index: Number(detail[1]) };
  const compare = /^قارن (?:المجموعة )?(\d{1,3})$/.exec(value);
  if (compare) return { kind: "compare", index: Number(compare[1]) };
  if (["قارن بالشهر الماضي", "مقارنة بالشهر الماضي", "قارن الشهر الماضي"].includes(value)) return { kind: "compare" };
  return null;
}
const display = (value: number) => {
  const integer = Math.trunc(value);
  return new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(Object.is(integer, -0) ? 0 : integer);
};
const money = (value: number | null) => value === null ? "غير متاح" : display(value);
export function comparisonDates(asOf: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || !Number.isFinite(Date.parse(asOf)) ||
    new Date(`${asOf}T00:00:00Z`).toISOString().slice(0, 10) !== asOf) throw new Error("تاريخ المقارنة غير صالح.");
  const year = Number(asOf.slice(0, 4)), month = Number(asOf.slice(5, 7)), day = Number(asOf.slice(8));
  const endOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const previousEnd = new Date(Date.UTC(year, month - 1, 0));
  const previousDay = day === endOfMonth ? previousEnd.getUTCDate() : Math.min(day, previousEnd.getUTCDate());
  const previousTo = new Date(Date.UTC(previousEnd.getUTCFullYear(), previousEnd.getUTCMonth(), previousDay)).toISOString().slice(0, 10);
  return { currentFrom: `${asOf.slice(0, 7)}-01`, currentTo: asOf,
    previousFrom: `${previousTo.slice(0, 7)}-01`, previousTo };
}
export function formatGroupDetails(branch: string, from: string, to: string, selected: { group: string; currency: string },
  customers: CustomerCollectionDetail[], warnings: string[]) {
  const rows = customers.filter(row => row.group === selected.group && row.currency === selected.currency)
    .sort((a, b) => b.closingDebt - a.closingDebt || b.invoiced - a.invoiced || a.name.localeCompare(b.name, "ar"));
  const lines = [`تفاصيل ${selected.group} (${selected.currency}) — ${branch}`, `الفترة: ${from} إلى ${to}`];
  if (!rows.length) lines.push("لا توجد تفاصيل عملاء ظاهرة لهذه المجموعة في الفترة.");
  rows.forEach((row, index) => lines.push(`\n${index + 1}. ${row.name} (${row.code})`,
    `المبيعات: ${display(row.invoiced)} · التحصيل: ${money(row.cashReceived)} · المرتجعات: ${money(row.returned ?? null)} · المديونية: ${display(row.closingDebt)}`,
    ...(row.closingCredit > 0.01 ? [`رصيد دائن منفصل: ${display(row.closingCredit)}`] : [])));
  lines.push("الترتيب حسب المديونية. المديونية حتى نهاية الفترة وتشمل أرصدة سابقة؛ التحصيل من إيصالات القبض وقد يشمل دفعات مقدمة.",
    "الأرقام بدون كسور؛ مجموعة العميل من الدليل الحالي.");
  if (warnings.length) lines.push(`تنبيهات: ${warnings.join(" ؛ ")}`);
  return lines.join("\n");
}
export function buildGroupDetailsDocument(branchId: string, branch: string, from: string, to: string,
  selected: { group: string; currency: string }, customers: CustomerCollectionDetail[], warnings: string[], fetchedAt: string) {
  const rows = customers.filter(row => row.group === selected.group && row.currency === selected.currency)
    .sort((a, b) => b.closingDebt - a.closingDebt || b.invoiced - a.invoiced || a.name.localeCompare(b.name, "ar"));
  const document: ReportExport = { key: "customer_group_details", branchId, title: "تفاصيل مجموعة العملاء",
    branch, period: `${from} — ${to}`, source: "ERPNext", updatedAt: fetchedAt, formats: ["pdf"],
    summary: [`المجموعة: ${selected.group} · العملة: ${selected.currency}`, `عدد سجلات العملاء: ${rows.length}`],
    columns: ["العميل", "رمز العميل", "المبيعات", "التحصيل", "المديونية", "رصيد دائن", "المرتجعات"],
    rows: rows.map(row => [row.name, row.code, row.invoiced, row.cashReceived, row.closingDebt, row.closingCredit, row.returned ?? null]),
    notes: ["الترتيب حسب المديونية. المديونية حتى نهاية الفترة وتشمل أرصدة سابقة.",
      "المرتجعات كما تظهر في كشف العملاء؛ لا تُصنّف الحركات الأخرى كتخفيضات دون مراجعة المستندات.",
      "التحصيل من إيصالات القبض وقد يشمل دفعات مقدمة؛ الرمز — يعني غير متاح.",
      "أعيد جلب البيانات من ERPNext وقد تختلف عن التقرير السابق إذا عُدلت القيود.",
      "مجموعة العميل حسب الدليل الحالي. المبالغ معروضة بدون كسور.", ...warnings] };
  const text = `تفاصيل ${selected.group} (${selected.currency}) — ${branch}\nالفترة: ${from} إلى ${to}\nعدد سجلات العملاء: ${rows.length}\nجارٍ إرسال التفاصيل في ملف PDF.`;
  return { text, document };
}
export function formatGroupComparison(current: CustomerGroupCollectionsReport, previous: CustomerGroupCollectionsReport,
  dates: ReturnType<typeof comparisonDates>, selected?: { group: string; currency: string }) {
  const key = (group: string, currency: string) => `${group}\u0000${currency}`;
  const matches = (row: typeof current.rows[number]) => !selected || (row.group === selected.group && row.currency === selected.currency);
  const old = new Map(previous.rows.filter(matches).map(row => [key(row.group, row.currency), row]));
  const now = new Map(current.rows.filter(matches).map(row => [key(row.group, row.currency), row]));
  const keys = new Set([...now.keys(), ...old.keys()]);
  const ordered = [...keys].sort((a, b) => {
    const x = now.get(a) || old.get(a)!, y = now.get(b) || old.get(b)!;
    return x.currency.localeCompare(y.currency, "ar") ||
      (now.get(b)?.totalInvoiced ?? -Infinity) - (now.get(a)?.totalInvoiced ?? -Infinity) || x.group.localeCompare(y.group, "ar");
  });
  const lines = [`مقارنة مجموعات العملاء — ${current.branch}`,
    `الحالية: ${dates.currentFrom} إلى ${dates.currentTo}`, `السابقة: ${dates.previousFrom} إلى ${dates.previousTo}`];
  const value = (row: typeof current.rows[number] | undefined, field: "totalInvoiced" | "totalCashReceived" | "closingDebt") =>
    !row ? "غير ظاهرة" : money(row[field]);
  const delta = (a: number | null | undefined, b: number | null | undefined) => {
    if (a == null || b == null) return "";
    const difference = a - b;
    if (difference !== 0 && Math.trunc(difference) === 0) return difference > 0 ? " · زيادة أقل من 1" : " · انخفاض أقل من 1";
    return ` · الفرق: ${display(difference)}`;
  };
  for (const id of ordered) {
    const a = now.get(id), b = old.get(id), row = a || b!;
    lines.push(`\n• ${row.group} (${row.currency})`,
      `المبيعات: ${value(a, "totalInvoiced")} | السابق: ${value(b, "totalInvoiced")}${delta(a?.totalInvoiced, b?.totalInvoiced)}`,
      `التحصيل: ${value(a, "totalCashReceived")} | السابق: ${value(b, "totalCashReceived")}${delta(a?.totalCashReceived, b?.totalCashReceived)}`,
      `المديونية حتى نهاية الفترة: ${value(a, "closingDebt")} | السابق: ${value(b, "closingDebt")}${delta(a?.closingDebt, b?.closingDebt)}`);
  }
  if (!ordered.length) lines.push("لا توجد مجموعات ظاهرة في الفترتين.");
  lines.push("الترتيب حسب المبيعات الحالية داخل كل عملة. الأرقام بدون كسور؛ التحصيل قد يشمل دفعات مقدمة.",
    "المديونية رصيد في نهاية كل فترة وليست مديونية الشهر فقط. ربط العملاء بالمجموعات حسب الدليل الحالي.");
  if (current.fetchedAt && previous.fetchedAt) lines.push(`أُعيد جلب البيانات من ERPNext: الحالية ${current.fetchedAt}، والسابقة ${previous.fetchedAt}.`);
  if (current.warnings.length || previous.warnings.length) lines.push(`تنبيهات: ${[...new Set([...current.warnings, ...previous.warnings])].join(" ؛ ")}`);
  return lines.join("\n");
}
