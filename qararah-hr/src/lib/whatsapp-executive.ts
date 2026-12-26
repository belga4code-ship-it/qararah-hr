import "server-only";
import { change } from "./sales-command";
import { centerSales } from "./whatsapp-center-sales";
import { centerReps } from "./whatsapp-center-reps";
import type { ReportCell, ReportExport } from "./whatsapp-report-export";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
type Table = Pick<ReportExport, "columns" | "rows">;

function numeric(value: ReportCell) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Read by column name so new history fields cannot shift the financial metrics.
function entries(table: Table) {
  const column = (name: string) => table.columns.indexOf(name);
  return table.rows.map((row) => {
    const code = row[column("العملة")];
    return {
      branch: String(row[column("الفرع")]),
      currency: typeof code === "string" && /^[A-Z]{3}$/.test(code) ? code : null,
      sales: numeric(row[column("صافي المبيعات")]),
      prior: numeric(row[column("الصافي السابق")]),
      payments: numeric(row[column("المقبوضات")]),
      item: row[column("الصنف")],
      rep: row[column("المندوب")],
    };
  });
}

type Entry = ReturnType<typeof entries>[number];

function daily(group: Entry[]) {
  const coverage = (n: number) => n === group.length ? "" : ` (${n}/${group.length})`;
  function total(field: "sales" | "payments") {
    const values = group.flatMap(r => r[field] ?? []);
    return values.length ? number.format(values.reduce((a, b) => a + b, 0)) + coverage(values.length) : "—";
  }
  const pairs = group.filter(r => r.sales !== null && r.prior !== null);
  const now = pairs.reduce((n, r) => n + r.sales!, 0);
  const prior = pairs.reduce((n, r) => n + r.prior!, 0);
  const growth = change(now, prior);
  const trend = growth === null ? "—" : number.format(growth) + "%";
  return `صافي المبيعات ${total("sales")} • المقبوضات ${total("payments")} • النمو عن أمس ${trend}${coverage(pairs.length)}`;
}

function leaders(rows: Entry[]) {
  const best = new Map<string, Entry>();
  for (const r of rows) {
    if (!r.currency || r.sales === null || r.sales <= 0) continue;
    if (r.sales > (best.get(r.currency)?.sales ?? 0)) best.set(r.currency, r);
  }
  return [...best.values()];
}

function value(r: Entry) {
  return number.format(r.sales!) + " " + r.currency;
}

export async function executive(ids: string[], repIds: string[], today: string): Promise<ReportExport> {
  const [sales, reps] = await Promise.all([
    centerSales(ids, today, today),
    repIds.length
      ? centerReps(repIds, today.slice(0, 8) + "01", today, "sales").catch(() => null)
      : null,
  ]);
  const branches = entries(sales);
  const summary: string[] = [];
  const currencies = new Set(branches.map(r => r.currency));
  for (const currency of currencies) {
    const group = branches.filter(r => r.currency === currency);
    if (!currency) {
      for (const r of group) summary.push(`${r.branch} • عملة غير معروفة • ${daily([r])}`);
      continue;
    }
    summary.push(currency + " • " + daily(group));
    const [best] = leaders(group);
    if (best) summary.push(`أعلى فرع بالمبيعات • ${best.branch} • ${value(best)}`);
  }

  // The source lists only each branch's top items, not portfolio-wide item totals.
  const items = sales.sections?.find(section => section.columns.includes("الصنف"));
  if (items) {
    for (const r of leaders(entries(items)))
      summary.push(`أعلى صنف في فرع واحد • ${r.item} — ${r.branch} • ${value(r)}`);
  }

  if (reps) {
    const people = entries(reps);
    const ranked = leaders(people);
    for (const r of ranked)
      summary.push(`أعلى مندوب منذ بداية الشهر • ${r.rep} — ${r.branch} • ${value(r)}`);
    if (!people.length) summary.push("لا توجد بيانات للمندوبين منذ بداية الشهر.");
    else if (!ranked.length) summary.push("لا توجد مبيعات موجبة بعملة معروفة لترتيب المندوبين.");
    if (reps.notes?.length || people.some(r => !r.currency || r.sales === null))
      summary.push("تنبيه • بيانات المندوبين جزئية. الترتيب حسب المبيعات المتاحة بعملة معروفة.");
  } else if (repIds.length) {
    summary.push("تنبيه • تعذر تحميل ترتيب المندوبين.");
  }

  const flags: string[] = [];
  for (const r of branches) {
    if (r.sales === null) continue;
    if (r.sales < 0) flags.push(r.branch + " صافي سالب");
    else if (r.sales === 0) flags.push(r.branch + " صافي المبيعات صفر");
    else if (r.prior !== null && r.sales < r.prior) flags.push(r.branch + " تراجع عن أمس");
    if (r.sales > 0 && r.payments === 0) flags.push(r.branch + " دون مقبوضات");
  }
  if (flags.length) summary.push("للمتابعة • " + flags.join("، "));
  // Keep the center's coverage warning, which also covers optional item outages.
  const partial = sales.summary.find(line => line.startsWith("بيانات جزئية"));
  const incomplete = branches.filter(r => !r.currency || r.sales === null || r.prior === null || r.payments === null);
  if (partial) summary.push(partial);
  else if (incomplete.length) summary.push("بيانات جزئية • " + incomplete.map(r => r.branch).join("، "));

  return {
    ...sales,
    key: "executive",
    title: "لوحة الإدارة اليومية",
    period: today,
    summary,
    chart: currencies.size === 1 && !currencies.has(null) ? sales.chart : undefined,
  };
}
