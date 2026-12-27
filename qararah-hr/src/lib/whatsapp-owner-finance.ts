import "server-only";
import { fetchDebts } from "./erpnext-debts";
import { fetchPayables } from "./erpnext-payables";
import { fetchStock } from "./erpnext-stock";
import { fetchProfitReport } from "./qararah-profit-report";
import { branchConnections, fetchBranchCompanyCurrency, fetchSalesReport } from "./erpnext-sales";
import { fetchCustomerGroupCollections } from "./erpnext-group-collections";
import { commandSales } from "./whatsapp-center-sales";
import { repReport } from "./erp-reps";
import { monthRange } from "./rep-performance";
import { fetchInventoryBranch } from "./inventory-analysis-source";
import { analyzeInventory } from "./inventory-analysis";
import { amount, period, shift } from "./sales-command";
import { reportBranches } from "./whatsapp-report-policy";
import {
  customerGroupProfitMatrix, dormantItemsByUnit, salesTotal, shiftMonthClamped, stockValue,
} from "./whatsapp-report-metrics";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const fmt = (value: number) => number.format(amount(value));
const missing = "غير متاح";

function requireData(value: unknown): asserts value {
  if (!value) throw Error("Incomplete report");
}

function byCurrency<T extends { currency: string }>(rows: T[]) {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const unit = row.currency.trim().toUpperCase();
    requireData(/^[A-Z]{3}$/.test(unit));
    const group = result.get(unit) ?? [];
    group.push(row);
    result.set(unit, group);
  }
  requireData(result.size);
  return result;
}

function sum<T>(rows: T[], field: (row: T) => unknown) {
  return amount(rows.reduce((n, row) => n + amount(field(row)), 0));
}

async function profits(id: string, from: string, to: string) {
  const { rows } = await fetchProfitReport(id, from, to, "Customer Group");
  for (const row of rows) {
    if (String(row.customer_group).trim().toLowerCase() === "total") continue;
    requireData(String(row.customer_group ?? "").trim());
    amount(row.gross_profit);
    amount(row.selling_amount);
  }
  const month = Number(to.slice(5, 7));
  const matrix = customerGroupProfitMatrix([{ rows, month }], [month]);
  const result = new Map<string, { gross: number; margin: number | null }>();
  for (const [unit, group] of byCurrency(matrix.rows)) {
    const gross = sum(group, r => r.total);
    const sales = sum(group, r => r.sales);
    result.set(unit, { gross, margin: sales > 0 ? 100 * gross / sales : null });
  }
  return result;
}

async function stagnant(id: string, to: string) {
  const from = shiftMonthClamped(to, -6);
  const input = await fetchInventoryBranch(id, from, to, "auto", false);
  const { coverage, asOf } = input.source;
  requireData(input.ledger && input.sales && asOf === to &&
    (!coverage || (coverage.completeMonths === coverage.totalMonths && !coverage.continuityProblems.length)));
  const { items } = analyzeInventory([input], {
    from, to, oldDollar: 1, currentDollar: 1, loadingPercent: 0, slowPercent: 0, targetCoverageMonths: 6,
  });
  const groups = dormantItemsByUnit(items, from);
  const count = [...groups.values()].reduce((n, group) => n + group.length, 0);
  return count ? [`${count} صنف متوفر دون بيع منذ 6 أشهر (${from})`] : [];
}

async function weekly(id: string, today: string, signal: AbortSignal) {
  // Exclude the current, potentially incomplete Saturday–Thursday week.
  const start = period(2, today).from;
  const totals: number[] = [];
  for (const offset of [-21, -14, -7]) {
    signal.throwIfAborted();
    const from = shift(start, offset);
    const { rows } = await fetchSalesReport({
      branch: id, from, to: shift(from, 5), group: "Item Group", measure: "Value",
    }, { skipQuantities: true });
    const roots = rows.filter(r => r.entity && !Number(r.indent));
    requireData(roots.length);
    for (const row of roots) amount(row.total);
    totals.push(salesTotal(roots));
  }
  return totals[0] > totals[1] && totals[1] > totals[2]
    ? [`تراجعت المبيعات أسبوعين متتاليين حتى ${shift(start, -2)} بعملة الشركة (الأقدم أولاً) ${totals.map(fmt).join("، ")}`]
    : [];
}

function debtTrend(unit: string, opening: number, closing: number, sales: number, paid: number) {
  return closing > opening && sales > paid && paid >= 0
    ? [`ارتفع دين العملاء من ${fmt(opening)} إلى ${fmt(closing)}، والتحصيل ${fmt(paid)} أقل من المبيعات ${fmt(sales)} ${unit} هذا الشهر`]
    : [];
}

export async function ownerFinance(
  access: Record<string, string[]>,
  mode: "finance" | "attention" | "profit" | "alerts",
  today: string,
  onProfit?: (id: string, unit: string, gross: number, margin: number | null, delta: number | null) => void,
): Promise<string> {
  const flags = mode === "attention" || mode === "alerts";
  if (!/^20\d\d-\d\d-\d\d$/.test(today) || !Number.isFinite(Date.parse(today)) || shift(today, 0) !== today)
    return mode === "alerts" ? "" : "تاريخ التقرير غير صالح.";
  const month = today.slice(0, 7);
  const { from, previousFrom, previousTo } = monthRange(month, today);
  const deadline = Date.now() + 180_000;
  const controller = new AbortController();
  const { signal } = controller;
  const sections: { name: string; label: string; read: () => Promise<string[]>; lines?: string[] }[] = [];
  let connections: ReturnType<typeof branchConnections> | undefined;

  for (const { id, name } of reportBranches) {
    const can = (key: string) => Object.hasOwn(access, key) && Array.isArray(access[key]) && access[key].includes(id);
    const add = (label: string, read: () => Promise<string[]>) => sections.push({ name, label, read });
    const config = async () => {
      const branch = (await (connections ??= branchConnections())).find(b => b.id === id);
      requireData(branch);
      signal.throwIfAborted();
      return branch;
    };
    let currency: Promise<string | null> | undefined;
    const base = () => currency ??= fetchBranchCompanyCurrency(id).catch(() => null);

    if (can("customer_group_profit")) add("إجمالي الربح", async () => {
      const current = await profits(id, from, today);
      signal.throwIfAborted();
      const prior = mode === "finance" ? null : await profits(id, previousFrom, previousTo).catch(() => null);
      const lines: string[] = [];
      for (const [unit, { gross, margin }] of current) {
        const old = prior?.get(unit);
        if (mode === "profit" && !signal.aborted) onProfit?.(id, unit, gross, margin, old ? gross - old.gross : null);
        if (flags) {
          if (margin == null || old?.margin == null) continue;
          if (old.margin - margin >= 2)
            lines.push(`انخفض هامش الربح الأولي (${unit}) من ${fmt(old.margin)}% إلى ${fmt(margin)}% مقارنة بـ ${previousFrom} – ${previousTo}`);
          continue;
        }
        lines.push(`إجمالي الربح الأولي ${fmt(gross)} ${unit} · الهامش ${margin == null ? missing : fmt(margin) + "%"}`);
        if (mode === "profit") lines.push(old
          ? `السابق ${fmt(old.gross)} ${unit} · الهامش ${old.margin == null ? missing : fmt(old.margin) + "%"} · الفرق ${fmt(gross - old.gross)} ${unit}`
          : `المقارنة (${unit}) ${missing}`);
      }
      if (flags) requireData(prior && [...current].some(([unit, p]) => p.margin != null && prior.get(unit)?.margin != null));
      return lines;
    });
    if (mode === "profit") continue;

    const debtAllowed = can("receivables") || can("branch_manager");
    let debts: ReturnType<typeof fetchDebts> | undefined;
    const balances = () => debts ??= fetchDebts(id, today, { balancesOnly: true });
    if (debtAllowed) add("ديون العملاء والمتأخرات", async () => {
      const report = await balances();
      if (flags) requireData(report.agingAvailable);
      const lines: string[] = [];
      for (const [unit, rows] of byCurrency(report.rows)) {
        if (flags) {
          const aged = rows.flatMap(r => r.aging).filter(a => a.days > 90 && a.amount > 0);
          if (aged.length) lines.push(`متأخرات تجاوزت 90 يوماً · ${fmt(sum(aged, a => a.amount))} ${unit}`);
        } else {
          const overdue = report.agingAvailable && rows.every(r => r.overdue != null)
            ? fmt(sum(rows, r => r.overdue)) + " " + unit : missing;
          lines.push(`ديون العملاء ${fmt(sum(rows, r => r.balance))} ${unit} · المتأخر ${overdue}`);
        }
      }
      return lines;
    });

    if (!flags && can("branch_manager")) add("مستحقات الموردين", async () => {
      const report = await fetchPayables(id, today);
      return [...byCurrency(report.rows.filter(r => r.balance > 0))].map(([unit, rows]) =>
        `مستحقات الموردين ${fmt(sum(rows, r => r.balance))} ${unit}`);
    });

    if (!flags && can("stock")) add("المخزون", async () => {
      const { rows } = await fetchStock(id, "Stock Balance", from, today, "", "");
      const positive = rows.filter(r => amount(r.bal_qty ?? r.actual_qty) > 0);
      requireData(positive.length);
      const value = sum(positive, r => stockValue(r));
      return [`قيمة المخزون الموجب ${fmt(value)} ${await base() || "بعملة الشركة"}`];
    });

    if (can("customer_group_collections")) add("تحصيل الشهر", async () => {
      const report = await fetchCustomerGroupCollections(id, Number(month.slice(0, 4)), Number(month.slice(5)),
        { from, asOf: today, includeCustomers: false });
      requireData(report.receiptsAvailable && report.asOf === today);
      return [...byCurrency(report.rows)].flatMap(([unit, rows]) => {
        const paid = sum(rows, r => r.totalCashReceived);
        return flags ? debtTrend(unit, sum(rows, r => r.openingDebt), sum(rows, r => r.closingDebt),
          sum(rows, r => r.totalInvoiced), paid) : [`تحصيل الشهر ${fmt(paid)} ${unit}`];
      });
    });
    else if (can("sales_center") && (!flags || debtAllowed)) add("تحصيل الشهر", async () => {
      const { bills, payments } = await commandSales(await config(), { from, to: today }, signal, deadline);
      requireData(payments != null);
      const unit = await base();
      if (!flags) return [`تحصيل الشهر ${fmt(payments)} ${unit || "بعملة الشركة"}`];
      requireData(unit && bills);
      const current = await balances();
      signal.throwIfAborted();
      const previous = await fetchDebts(id, shift(from, -1), { balancesOnly: true, skipAging: true });
      const total = (report: typeof current) => {
        const rows = byCurrency(report.rows).get(unit);
        requireData(rows);
        return sum(rows, r => r.balance);
      };
      return debtTrend(unit, total(previous), total(current), bills.sales, payments);
    });

    if (flags && can("sales_center")) add("المبيعات الأسبوعية", () => weekly(id, today, signal));
    if (flags && can("reps_center")) add("المندوبون", async () => {
      const report = await repReport(await config(), month, today, signal);
      requireData(report.priorAvailable && report.verified && report.reps.some(r => r.growth != null));
      const count = report.reps.filter(r => r.growth != null && r.growth <= -20).length;
      return count ? [`تراجعت مبيعات ${count} من المندوبين بنسبة 20% أو أكثر مقارنة بـ ${previousFrom} – ${previousTo}`] : [];
    });
    if (flags && can("stagnant_stock")) add("الركود", () => stagnant(id, today));
  }

  // Bound simultaneous report calls and stop scheduling when the shared budget expires.
  let next = 0;
  async function worker() {
    while (!signal.aborted && next < sections.length) {
      const section = sections[next++];
      try { section.lines = await section.read(); } catch { /* Never forward ERP errors to WhatsApp. */ }
    }
  }
  const timeout = setTimeout(() => controller.abort(), deadline - Date.now());
  await Promise.race([
    Promise.all(Array.from({ length: Math.min(3, sections.length) }, worker)),
    new Promise(resolve => signal.addEventListener("abort", resolve, { once: true })),
  ]);
  clearTimeout(timeout);

  const output: string[] = [];
  let last = "";
  for (const { name, label, lines } of sections) {
    const visible = lines ?? (mode === "alerts" ? [] : [`${label} · ${missing}`]);
    if (!visible.length) continue;
    if (name !== last) output.push(`\n*${name}*`);
    output.push(...visible);
    last = name;
  }
  if (!output.length && mode === "alerts") return "";
  if (!sections.length) return "لا توجد تقارير متاحة ضمن الصلاحيات.";
  const title = flags ? "مؤشرات تستحق الانتباه" : mode === "profit" ? "الربح الإجمالي الأولي" : "الموقف المالي";
  const header = [`*${title}* · ${from} – ${today}`];
  if (mode === "profit") header.push(`المقارنة مع ${previousFrom} – ${previousTo}`);
  if (mode === "attention" && !sections.some(s => s.lines?.length)) header.push("لا توجد مؤشرات مؤكدة في البيانات المتاحة.");
  return [...header, ...output].join("\n");
}
