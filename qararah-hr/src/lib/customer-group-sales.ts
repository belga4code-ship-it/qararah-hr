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
    if (entry.overdue !== null) {
      if (row.overdue === null || !Number.isFinite(row.overdue)) entry.overdue = null;
      else entry.overdue += row.overdue;
    }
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

export type CustomerGroupCombined = {
  groups: { name: string; sales: number; debts: CustomerGroupDebt[] }[];
  customers: { code: string; name: string; group: string; sales: number;
    currency: string; balance: number; overdue: number | null; credits: number }[];
};

export function customerGroupPdfHighlights(report: CustomerGroupCombined) {
  const byGroup: CustomerGroupCombined["customers"][] = [];
  for (const group of report.groups) {
    const members = report.customers.filter(customer => customer.group === group.name);
    const chosen = new Map<string, (typeof members)[number]>();
    for (const field of ["sales", "balance", "credits"] as const) {
      const count = field === "credits" ? 3 : 5;
      for (const customer of [...members].filter(row => row[field] > 0)
        .sort((a, b) => b[field] - a[field]).slice(0, count))
        chosen.set(`${customer.code}\u0000${customer.currency}`, customer);
    }
    if (!chosen.size && members[0]) chosen.set(`${members[0].code}\u0000${members[0].currency}`, members[0]);
    byGroup.push([...chosen.values()]);
  }
  const selected: CustomerGroupCombined["customers"] = [];
  for (let index = 0; selected.length < 30 && byGroup.some(group => index < group.length); index++)
    for (const group of byGroup) {
      if (selected.length >= 30) break;
      if (group[index]) selected.push(group[index]);
    }
  return selected;
}

export function combineCustomerGroupSalesAndDebts(input: {
  groupSales: { name: string; amount: number }[];
  customerSales: { code: string; amount: number }[];
  directory: { code: string; name: string; group: string }[];
  debts: { customerCode: string; name: string; group: string; currency: string;
    balance: number; overdue: number | null }[];
  credits: { id: string; name: string; group: string; currency: string; balance: number }[];
  agingAvailable: boolean;
}): CustomerGroupCombined {
  const directory = new Map(input.directory.map(customer => [customer.code, customer]));
  if (!directory.size || directory.size !== input.directory.length)
    throw new Error("دليل العملاء غير مكتمل أو يحتوي على رموز مكررة.");
  const sales = new Map<string, number>();
  for (const row of input.customerSales) {
    if (!row.code || !Number.isFinite(row.amount)) throw new Error("مبيعات العملاء غير مكتملة.");
    if (!directory.has(row.code)) throw new Error("عميل مبيعات غير موجود في دليل العملاء.");
    sales.set(row.code, (sales.get(row.code) || 0) + row.amount);
  }
  const groupSales = new Map(input.groupSales.map(row => [row.name, row.amount]));
  const details = new Map<string, { code: string; name: string; group: string; sales: number;
    currency: string; balance: number; overdue: number | null; credits: number }>();
  const keyOf = (code: string, currency: string) => `${code}\u0000${currency}`;
  const ensure = (code: string, currency: string, name: string, group: string) => {
    const key = keyOf(code, currency);
    let row = details.get(key);
    if (!row) {
      row = { code, name, group, sales: 0, currency, balance: 0,
        overdue: input.agingAvailable ? 0 : null, credits: 0 };
      details.set(key, row);
    }
    return row;
  };
  for (const row of input.debts) {
    if (!Number.isFinite(row.balance) || row.balance < 0) throw new Error("رصيد عميل غير صالح.");
    const customer = directory.get(row.customerCode);
    if (!customer) throw new Error("عميل ذمم غير موجود في دليل العملاء.");
    const detail = ensure(row.customerCode, row.currency, customer.name || row.name, customer.group || row.group);
    detail.balance += row.balance;
    if (detail.overdue !== null) {
      if (row.overdue === null || !Number.isFinite(row.overdue)) detail.overdue = null;
      else detail.overdue += row.overdue;
    }
  }
  for (const row of input.credits) {
    if (!Number.isFinite(row.balance) || row.balance < 0) throw new Error("رصيد دائن غير صالح.");
    const code = row.id.endsWith(`|${row.currency}`) ? row.id.slice(0, -(row.currency.length + 1)) : "";
    const customer = directory.get(code);
    if (!customer) throw new Error("عميل رصيد دائن غير موجود في دليل العملاء.");
    ensure(code, row.currency, customer.name || row.name, customer.group || row.group).credits += row.balance;
  }
  for (const customer of input.directory) {
    if (!customer.group || customer.group === "غير محدد")
      throw new Error("مجموعة عميل غير محددة في دليل العملاء.");
    const existing = [...details.values()].filter(row => row.code === customer.code);
    const first = existing[0] || ensure(customer.code, "—", customer.name, customer.group);
    first.sales = sales.get(customer.code) || 0;
  }
  const groupedSales = new Map<string, number>();
  for (const customer of input.directory)
    groupedSales.set(customer.group, (groupedSales.get(customer.group) || 0) + (sales.get(customer.code) || 0));
  for (const [group, amount] of groupedSales) {
    const source = groupSales.get(group) || 0;
    if (Math.abs(source - amount) > 0.01)
      throw new Error(`مبيعات عملاء المجموعة لا تطابق تقرير المجموعات: ${group}.`);
  }
  for (const [group, amount] of groupSales)
    if (!groupedSales.has(group) && Math.abs(amount) > 0.01)
      throw new Error(`مجموعة المبيعات غير موجودة في دليل العملاء: ${group}.`);
  const debtGroups = summarizeCustomerGroupDebts(input.debts.map(row => ({ group: row.group,
    currency: row.currency, balance: row.balance, overdue: row.overdue })),
  input.credits.map(row => ({ group: row.group, currency: row.currency, balance: row.balance })),
  input.agingAvailable);
  const groups = [...new Set([...groupSales.keys(), ...groupedSales.keys(), ...debtGroups.keys()])]
    .map(name => ({ name, sales: groupSales.get(name) || 0, debts: debtGroups.get(name) || [] }))
    .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name, "ar"));
  const groupOrder = new Map(groups.map((group, index) => [group.name, index]));
  return { groups, customers: [...details.values()].sort((a, b) =>
    (groupOrder.get(a.group) ?? Infinity) - (groupOrder.get(b.group) ?? Infinity) ||
    b.sales - a.sales || a.name.localeCompare(b.name, "ar")) };
}
