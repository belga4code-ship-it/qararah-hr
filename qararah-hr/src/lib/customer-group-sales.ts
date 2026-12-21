export type CustomerGroupSalesRow = {
  name: string;
  depth: number;
  directSales: number;
  salesWithChildren: number;
  hasChildren: boolean;
};

export type CustomerGroupDebt = {
  name: string;
  currency: string;
  balance: number;
  overdue: number | null;
  credits: number;
  customers: number;
};

export function summarizeCustomerGroupDebts(
  rows: { group: string; currency: string; balance: number; overdue: number | null }[],
  credits: { group: string; currency: string; balance: number }[],
  agingAvailable: boolean,
): Map<string, CustomerGroupDebt[]> {
  const groups = new Map<string, Map<string, CustomerGroupDebt>>();
  const get = (group: string, currency: string) => {
    const name = group.trim() || "غير محدد";
    const unit = currency.trim() || "عملة غير محددة";
    if (!groups.has(name)) groups.set(name, new Map());
    const byCurrency = groups.get(name)!;
    if (!byCurrency.has(unit)) byCurrency.set(unit, { name, currency: unit, balance: 0,
      overdue: agingAvailable ? 0 : null, credits: 0, customers: 0 });
    return byCurrency.get(unit)!;
  };
  for (const row of rows) {
    if (!Number.isFinite(row.balance) || row.balance <= 0) continue;
    const entry = get(row.group, row.currency);
    entry.balance += row.balance;
    entry.customers++;
    if (entry.overdue !== null && row.overdue !== null && Number.isFinite(row.overdue))
      entry.overdue += row.overdue;
  }
  for (const credit of credits) {
    if (!Number.isFinite(credit.balance) || credit.balance <= 0) continue;
    get(credit.group, credit.currency).credits += credit.balance;
  }
  return new Map([...groups].map(([name, byCurrency]) => [name, [...byCurrency.values()]
    .sort((a, b) => a.currency.localeCompare(b.currency, "ar"))]));
}

export function rankCustomerGroupSales(rows: Record<string, string | number | null>[]): CustomerGroupSalesRow[] {
  const groups: Array<CustomerGroupSalesRow & { childSales: number }> = [];
  const parents: Array<CustomerGroupSalesRow & { childSales: number }> = [];
  for (const row of rows) {
    const name = String(row.entity ?? "").trim();
    const depth = Number(row.indent);
    const salesWithChildren = Number(row.total);
    if (!name || row.total == null || !Number.isInteger(depth) || depth < 0 ||
        !Number.isFinite(salesWithChildren)) continue;
    while (parents.length && parents[parents.length - 1].depth >= depth) parents.pop();
    const parent = parents[parents.length - 1];
    if (parent) { parent.childSales += salesWithChildren; parent.hasChildren = true; }
    const group = { name, depth, directSales: 0, salesWithChildren, childSales: 0, hasChildren: false };
    if (depth > 0) groups.push(group);
    parents.push(group);
  }
  return groups.map(group => ({ name: group.name, depth: group.depth,
    directSales: Math.abs(group.salesWithChildren - group.childSales) < 0.000001 ? 0 :
      group.salesWithChildren - group.childSales,
    salesWithChildren: group.salesWithChildren, hasChildren: group.hasChildren }))
    .sort((a, b) => b.directSales - a.directSales || b.salesWithChildren - a.salesWithChildren ||
      a.name.localeCompare(b.name, "ar"));
}
