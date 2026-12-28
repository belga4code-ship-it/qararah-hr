export type Range = { from: string; to: string };
export const presets = ["اليوم", "أمس", "هذا الأسبوع", "هذا الشهر", "هذه السنة", "فترة مخصصة"];
export function shift(date: string, days: number) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}
export function period(index: number, today: string): Range {
  const to = index === 1 ? shift(today, -1) : today;
  const from =
    index === 2
      ? shift(today, -((new Date(today).getUTCDay() + 1) % 7))
      : index === 3
        ? today.slice(0, 8) + "01"
        : index === 4
          ? today.slice(0, 5) + "01-01"
          : to;
  return { from, to };
}
export function previous({ from, to }: Range) {
  return { from: shift(from, -1 - (Date.parse(to) - Date.parse(from)) / 86400000), to: shift(from, -1) };
}
export function days({ from, to }: Range) {
  return Array.from({ length: 1 + (Date.parse(to) - Date.parse(from)) / 86400000 }, (_, i) => shift(from, i));
}
export type Entry = { name: string; value: number };
export type Invoice = {
  posting_date: string;
  customer: string;
  customer_name: string;
  is_return: number;
  base_net_total: number;
};
export function amount(value: unknown) {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    String(value).trim() === "" ||
    !Number.isFinite(Number(value))
  )
    throw Error("Invalid ERP amount");
  return Number(value);
}
export function summarize(rows: Invoice[], range: Range) {
  const daily = Object.fromEntries(days(range).map((d) => [d, 0]));
  const accounts = new Map<string, Entry>();
  const buying = new Set<string>();
  let invoices = 0,
    gross = 0,
    sales = 0;
  for (const row of rows) {
    const value = amount(row.base_net_total);
    if (!row.customer || !Object.hasOwn(daily, row.posting_date)) throw Error("Invalid invoice");
    daily[row.posting_date] += value;
    sales += value;
    if (amount(row.is_return) === 0) {
      buying.add(row.customer);
      invoices++;
      gross += value;
    }
    const item = accounts.get(row.customer) ?? { name: row.customer_name || row.customer, value: 0 };
    item.value += value;
    accounts.set(row.customer, item);
  }
  for (const key of accounts.keys()) if (!buying.has(key)) accounts.delete(key);
  return { sales, gross, invoices, customers: accounts.size, daily, accounts };
}
export function top(entries: Entry[], n = 5) {
  return entries
    .filter((e) => e.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, n);
}
export function invoiceSummary(current: Invoice[], before: Invoice[] | null, range: Range) {
  const { accounts, ...now } = summarize(current, range);
  const prior = before && summarize(before, previous(range));
  return {
    ...now,
    previous: prior?.sales ?? null,
    priorDaily: prior?.daily ?? null,
    buyers: top([...accounts.values()]),
    lost: prior
      ? top(
          [...prior.accounts].filter(([id]) => !accounts.has(id)).map(([, e]) => e),
          5,
        )
      : [],
  };
}
export type Branch = { id: string; name: string; configured: boolean };
export type Debtor = {
  customerCode: string;
  name: string;
  balance: number;
  lastPayment: string | null;
  lastAmount: number | null;
  daysSincePayment: number | null;
  purchase: { date: string; amount: number } | null;
};
export function latestReceipt(rows: unknown, currency: string, asOf: string) {
  if (!Array.isArray(rows)) throw Error("Invalid receipt response");
  if (!rows.length) return { lastPayment: null, lastAmount: null, daysSincePayment: null };
  const row = rows[0];
  const date = row?.posting_date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date || date > asOf ||
      String(row.paid_from_account_currency || "").toUpperCase() !== currency.toUpperCase())
    throw Error("Invalid receipt date or currency");
  const value = amount(row.paid_amount);
  if (value < 0) throw Error("Invalid receipt amount");
  return { lastPayment: date, lastAmount: value,
    daysSincePayment: Math.floor((Date.parse(asOf) - Date.parse(date)) / 86400000) };
}
export type DebtBreakdown = Record<"internal" | "advances" | "legacy", { name: string; debit: number; credit: number }[]>;
export type Report = {
  currency: string | null;
  bills: ReturnType<typeof invoiceSummary> | null;
  payments: number | null;
  items: Entry[] | null;
  profit: number | null;
  debts: {
    total: number;
    date: string;
    customers: Debtor[];
    breakdown: DebtBreakdown;
    purchaseFailed: boolean;
    paymentFailed: boolean;
    otherCurrencies: boolean;
  } | null;
  stock: { stagnant: number; date: string; short: string[] } | null;
};
export type Row = Branch & { report?: Report; failed?: boolean };
export function change(now: number, prev: number) {
  return prev > 0 ? ((now - prev) / prev) * 100 : null;
}
export function totals(reports: Report[]) {
  const bills = reports.flatMap((r) => (r.bills ? [r.bills] : []));
  const pairs = bills.filter((b) => b.previous !== null);
  const profitable = reports.filter((r) => r.profit !== null && r.bills);
  function sum<T>(rows: T[], value: (r: T) => number) {
    return rows.reduce((a, b) => a + value(b), 0);
  }
  const revenue = sum(profitable, (r) => r.bills!.sales);
  const invoices = sum(bills, (b) => b.invoices);
  function metric(values: (number | undefined | null)[]) {
    const numbers = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    return { count: numbers.length, value: numbers.length ? sum(numbers, (n) => n) : null };
  }
  return {
    sales: metric(bills.map((b) => b.sales)),
    growth: change(
      sum(pairs, (b) => b.sales),
      sum(pairs, (b) => b.previous!),
    ),
    pairs: pairs.length,
    profit: metric(reports.map((r) => r.profit)),
    margin: {
      count: profitable.length,
      value: revenue > 0 ? (sum(profitable, (r) => r.profit!) / revenue) * 100 : null,
    },
    payments: metric(reports.map((r) => r.payments)),
    debts: metric(reports.map((r) => r.debts?.total)),
    invoices: metric(bills.map((b) => b.invoices)),
    customers: metric(bills.map((b) => b.customers)),
    average: { count: bills.length, value: invoices ? sum(bills, (b) => b.gross) / invoices : null },
    stagnant: metric(reports.map((r) => r.stock?.stagnant)),
  };
}

export function topDebtors(scope: Row[]) {
  return scope
    .flatMap(({ id, name, report }) => (report?.debts?.customers ?? []).map((c) => ({ ...c, branch: name, branchId: id })))
    .sort((a, b) => b.balance - a.balance)
    .slice(0, 10);
}

export function selectedBranches<T extends Branch>(branches: T[], ids: readonly string[]) {
  return branches.filter((b) => ids.includes(b.id));
}

export function missingSources(r?: Report) {
  const sales = [
    !r?.bills && "الفواتير",
    r?.bills?.previous === null && "المقارنة",
    r?.payments == null && "التحصيل",
  ].filter(Boolean);
  const analysis = [
    !r?.currency && "العملة",
    !r?.items && "الأصناف",
    r?.profit == null && "الربح",
    !r?.debts && "الديون",
    r?.debts?.purchaseFailed && "بعض بيانات آخر شراء",
    r?.debts?.paymentFailed && "بعض بيانات آخر سند قبض",
    !r?.stock && "المخزون",
  ].filter(Boolean);
  return { sales, analysis };
}

export function completeReport(current: Report, incoming: Partial<Report>): Report {
  if (current.currency && incoming.currency && current.currency !== incoming.currency)
    throw Error("Currency changed during refresh");
  const debts = current.debts, update = incoming.debts;
  // Keep a coherent snapshot if retrying one debt detail loses another.
  const useUpdate = update && (!debts ||
    ((!update.paymentFailed || debts.paymentFailed) && (!update.purchaseFailed || debts.purchaseFailed)));
  return {
    currency: current.currency ?? incoming.currency ?? null,
    bills: current.bills?.previous != null ? current.bills : incoming.bills ?? current.bills,
    payments: current.payments ?? incoming.payments ?? null,
    items: current.items ?? incoming.items ?? null,
    profit: current.profit ?? incoming.profit ?? null,
    debts: useUpdate ? update : debts,
    stock: current.stock ?? incoming.stock ?? null,
  };
}
