import "server-only";
import { change, period, shift, type Range } from "./sales-command";
import { centerSales, type BranchPeriods } from "./whatsapp-center-sales";
import type { ReportExport } from "./whatsapp-report-export";

const titles = {
  month: "الشهر هذا لليوم",
  week: "الأسبوع هذا",
  lastMonth: "الشهر اللي فات بالكامل",
  lastWeek: "الأسبوع اللي فات بالكامل",
  year: "من أول السنة لليوم",
  six: "آخر 6 شهور",
  branches: "الفروع من أول الشهر لليوم",
};
type Mode = keyof typeof titles;
type Value = number | null;
type Metrics = { sales: Value; receipts: Value; returns: Value };

function monthStart(today: string, offset: number) {
  const date = new Date(today);
  date.setUTCMonth(date.getUTCMonth() + offset, 1);
  return date.toISOString().slice(0, 10);
}

function ranges(mode: Exclude<Mode, "six">, today: string) {
  if (mode === "week" || mode === "lastWeek") {
    const start = period(2, today).from;
    const from = mode === "week" ? start : shift(start, -7);
    const end = shift(from, 5);
    const to = today < end ? today : end;
    return [{ from, to }, { from: shift(from, -7), to: shift(to, -7) }];
  }
  const first = monthStart(today, 0);
  const last = monthStart(today, -1);
  if (mode === "lastMonth") {
    return [{ from: last, to: shift(first, -1) }, { from: monthStart(today, -2), to: shift(last, -1) }];
  }
  const year = mode === "year";
  const priorMonth = year ? monthStart(today, -12) : last;
  const sameDay = priorMonth.slice(0, 8) + today.slice(8);
  const end = shift(monthStart(priorMonth, 1), -1);
  return [
    period(year ? 4 : 3, today),
    { from: year ? period(4, priorMonth).from : last, to: sameDay < end ? sameDay : end },
  ];
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const display = (value: Value) => value === null ? "—" : number.format(value);
const dates = ({ from, to }: Range) => from + " – " + to;

function compare(now: Value, before: Value) {
  const diff = now === null || before === null ? null : now - before;
  const rate = now === null || before === null ? null : change(now, before);
  const growth = rate === null ? null : percent.format(rate) + "%";
  const direction = diff === null ? "المقارنة مش متاحة" : diff === 0 ? "نفس القيمة"
    : (diff > 0 ? "زاد " : "نقص ") + display(Math.abs(diff));
  return { diff, growth, text: direction + (growth ? " (" + growth + ")" : "") };
}

// A successful empty scan means zero. A failed scan must remain unknown.
function metrics({ bills, receipts }: BranchPeriods["current"], key: string): Metrics {
  return {
    sales: bills ? bills.get(key)?.sales ?? 0 : null,
    returns: bills ? bills.get(key)?.returns ?? 0 : null,
    receipts: receipts ? receipts.get(key) ?? 0 : null,
  };
}

function sum(values: Metrics[]): Metrics {
  function total(field: keyof Metrics) {
    let result = 0;
    for (const row of values) {
      const value = row[field];
      if (value === null) return null;
      result += value;
    }
    return result;
  }
  return { sales: total("sales"), receipts: total("receipts"), returns: total("returns") };
}

function describe(now: Metrics, prior: Metrics) {
  function line(label: string, field: keyof Metrics) {
    return label + " " + display(now[field]) + " مقابل " + display(prior[field]) +
      " • " + compare(now[field], prior[field]).text;
  }
  return [line("صافي المبيعات", "sales"), line("اللي حصّلناه", "receipts"),
    "المرتجعات " + display(now.returns) + " مقابل " + display(prior.returns)];
}

export async function periodReport(ids: string[], mode: Mode, today: string): Promise<ReportExport> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || !Number.isFinite(Date.parse(today)) || shift(today, 0) !== today) throw Error("تاريخ غير صحيح");
  const [range, comparison] = mode === "six"
    ? [{ from: monthStart(today, -5), to: today }, null] as const
    : ranges(mode, today);
  const branches = await centerSales(ids, range.from, range.to, comparison ? { comparison } : { monthly: true });
  const summary: string[] = [];
  if (comparison) summary.push("مقابل " + dates(comparison));
  else summary.push("الشهر الحالي لحد اليوم • الصافي بعد المرتجعات");
  const rows: ReportExport["rows"] = [];
  const groups = new Map<string | BranchPeriods, BranchPeriods[]>();
  const partial: string[] = [];
  for (const branch of branches) {
    const { currency, current, prior } = branch;
    const missing = !current.bills || !current.receipts || (comparison && (!prior.bills || !prior.receipts));
    if (!currency || missing) partial.push(branch.name);
    // Keep unknown currencies separate. Show incomplete branches individually
    // so the two sides of a comparison always cover the same branches.
    const key = !currency || missing ? branch : currency;
    const group = groups.get(key) ?? [];
    group.push(branch);
    groups.set(key, group);
  }
  if (partial.length) summary.unshift("بيانات جزئية ⚠️ التقرير غير مكتمل. فروع ببيانات كاملة "+(branches.length-partial.length)+" من "+branches.length+"\nالنقص في "+partial.join("، ")+" • — تعني مش متاح");
  if (groups.size > 1) summary.push("كل عملة بروحها، والفرع اللي بياناته ناقصة معروض وحده.");

  for (const [key, group] of groups) {
    const currency = group[0].currency;
    const unit = currency === "LYD" ? "دينار ليبي" : currency ?? "عملة مش معروفة";
    const label = group.length === 1 ? group[0].name + " • " + unit : (group.length === 2 ? "الفرعين" : group.length + " فروع") + " • " + unit;
    summary.push(label);
    if (!comparison) {
      for (let offset = -5; offset <= 0; offset++) {
        const month = monthStart(today, offset).slice(0, 7);
        const now = sum(group.map(b => metrics(b.current, month)));
        const name = typeof key === "string" ? month : month + " • " + key.name;
        rows.push([name, currency, now.sales, now.receipts, now.returns]);
        summary.push(month + " • الصافي " + display(now.sales) + " • حصّلنا " + display(now.receipts) +
          " • المرتجعات " + display(now.returns));
      }
      continue;
    }
    const pairs = group.map(b => ({
      name: b.name, now: metrics(b.current, range.from), prior: metrics(b.prior, comparison.from),
    }));
    summary.push(...describe(sum(pairs.map(p => p.now)), sum(pairs.map(p => p.prior))));
    for (const { name, now, prior } of pairs) {
      const sales = compare(now.sales, prior.sales);
      const receipts = compare(now.receipts, prior.receipts);
      rows.push([name, currency, now.sales, prior.sales, sales.diff, sales.growth,
        now.receipts, prior.receipts, receipts.diff, receipts.growth, now.returns, prior.returns]);
      if (mode === "branches" && group.length > 1) summary.push([name, ...describe(now, prior)].join("\n"));
    }
  }
  return {
    key: "period_" + mode,
    branchId: branches.length === 1 ? ids[0] : "holding",
    branch: branches.map(b => b.name).join("، "),
    title: titles[mode], period: dates(range), source: "ERPNext", updatedAt: new Date().toISOString(),
    summary, rows,
    columns: comparison ? [
      "الفرع", "العملة", "صافي المبيعات", "الصافي السابق", "فرق المبيعات", "النمو",
      "المقبوضات", "المقبوضات السابقة", "فرق المقبوضات", "نمو المقبوضات", "قيمة المرتجعات", "المرتجعات السابقة",
    ] : ["الشهر", "العملة", "صافي المبيعات", "المقبوضات", "قيمة المرتجعات"],
    notes: [
      ...(comparison ? ["فترة المقارنة " + dates(comparison)] : []),
      "الصافي بعد المرتجعات وقبل الضريبة. المقبوضات من سندات استلام العملاء. النسبة تظهر لما القيمة السابقة تكون موجبة.",
    ],
  };
}
