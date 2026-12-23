export type SalesTotalRow = { indent?: string | number | null; entity?: string | number | null; total?: string | number | null };

export function salesTotal(rows: SalesTotalRow[]) {
  let total = 0;
  for (const row of rows) {
    if (Number(row.indent) || !row.entity) continue;
    if (row.total === null || row.total === undefined || row.total === "")
      throw new Error("تقرير المبيعات يحتوي على قيمة ناقصة.");
    const amount = Number(row.total);
    if (!Number.isFinite(amount)) throw new Error("تقرير المبيعات يحتوي على قيمة غير صالحة.");
    total += amount;
  }
  return total;
}

export function customerGroupSalesRanking(rows: SalesTotalRow[]) {
  if (!rows.length) return [];
  const rootTotal = Number(rows[0].total);
  if (!rows[0].entity || Number(rows[0].indent) !== 0 || rows[0].total === null ||
      rows[0].total === undefined || !Number.isFinite(rootTotal))
    throw new Error("إجمالي مجموعات العملاء في تقرير المبيعات غير صالح.");
  const ranked: { name: string; amount: number }[] = [];
  for (let index = 1; index < rows.length; index++) {
    const row = rows[index];
    const name = String(row.entity || "").trim();
    const indent = Number(row.indent);
    const total = Number(row.total);
    if (!name || !Number.isInteger(indent) || indent < 1 || row.total === null ||
        row.total === undefined || !Number.isFinite(total))
      throw new Error("تجميع مجموعات العملاء في تقرير المبيعات غير مكتمل.");
    let direct = total;
    for (let child = index + 1; child < rows.length; child++) {
      const childIndent = Number(rows[child].indent);
      if (!Number.isInteger(childIndent)) throw new Error("ترتيب مجموعات العملاء غير صالح.");
      if (childIndent <= indent) break;
      if (childIndent === indent + 1) {
        const childTotal = Number(rows[child].total);
        if (rows[child].total === null || rows[child].total === undefined || !Number.isFinite(childTotal))
          throw new Error("قيمة مبيعات مجموعة عميل غير صالحة.");
        direct -= childTotal;
      }
    }
    if (Math.abs(direct) > 0.000001) ranked.push({ name, amount: direct });
  }
  if (Math.abs(rootTotal - ranked.reduce((sum, row) => sum + row.amount, 0)) > 0.01)
    throw new Error("إجمالي مبيعات مجموعات العملاء لا يطابق تفاصيل التقرير.");
  return ranked.sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "ar"));
}

export function customerGroupProfitRanking(rows: Record<string, string | number | null>[]) {
  const ranked: { name: string; amount: number; sales: number; currency: string }[] = [];
  for (const row of rows) {
    const name = String(row.customer_group || "").trim();
    if (!name || name.toLowerCase() === "total") continue;
    const amount = Number(row.gross_profit);
    const sales = Number(row.selling_amount);
    const currency = String(row.currency || "").trim();
    if (row.gross_profit === null || row.selling_amount === null || !Number.isFinite(amount) ||
        !Number.isFinite(sales) || !currency)
      throw new Error("قيمة ربحية مجموعة عميل أو عملتها غير صالحة.");
    ranked.push({ name, amount, sales, currency });
  }
  return ranked.sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount ||
    a.name.localeCompare(b.name, "ar"));
}

export function customerGroupPeriod(today: string, year: number | null, month: number | null = null) {
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today) || year !== null &&
      (!Number.isInteger(year) || year < 2000 || year > currentYear))
    throw new Error("اختر سنة صحيحة ليست في المستقبل.");
  if (month !== null && (!Number.isInteger(month) || month < 1 || month > 12 ||
      (year ?? currentYear) === currentYear && month > currentMonth))
    throw new Error("اختر شهرًا صحيحًا ليس في المستقبل.");
  if (month !== null) {
    const selectedYear = year ?? currentYear;
    const prefix = `${selectedYear}-${String(month).padStart(2, "0")}`;
    const end = selectedYear === currentYear && month === currentMonth ? today :
      `${prefix}-${new Date(Date.UTC(selectedYear, month, 0)).getUTCDate()}`;
    return { from: `${prefix}-01`, to: end };
  }
  return { from: year === null ? `${today.slice(0, 7)}-01` : `${year}-01-01`,
    to: year === null || year === currentYear ? today : `${year}-12-31` };
}

export function customerGroupMonths(today: string, year: number | null, selected: number[] | null) {
  const selectedYear = year ?? Number(today.slice(0, 4));
  customerGroupPeriod(today, selectedYear);
  const endMonth = selectedYear === Number(today.slice(0, 4)) ? Number(today.slice(5, 7)) : 12;
  if (selected && (selected.length < 2 || selected.length > 12 ||
      new Set(selected).size !== selected.length)) throw new Error("اختر شهرين مختلفين على الأقل للمقارنة.");
  const months = selected ? [...selected].sort((a, b) => a - b) :
    Array.from({ length: endMonth }, (_, index) => index + 1);
  for (const month of months) customerGroupPeriod(today, selectedYear, month);
  return { year: selectedYear, months, endMonth };
}

export function customerGroupDebtDate(today: string, year: number, selectedMonths: number[] | null) {
  return selectedMonths?.length ? customerGroupPeriod(today, year, Math.max(...selectedMonths)).to :
    customerGroupPeriod(today, year).to;
}

export function customerGroupSalesMatrix(rows: Record<string, string | number | null>[],
  fields: { month: number; field: string }[], displayedMonths: number[]) {
  const groups = new Map<string, { name: string; values: Map<number, number> }>();
  const checks: { month: number; source: number; calculated: number; difference: number }[] = [];
  for (const { month, field } of fields) {
    if (!rows.length || !(field in rows[0])) throw new Error("عمود الشهر غير موجود في تحليل المبيعات.");
    const shaped = rows.map(row => ({ entity: row.entity, indent: row.indent, total: row[field] ?? 0 }));
    const ranked = customerGroupSalesRanking(shaped);
    const source = Number(shaped[0].total);
    const calculated = ranked.reduce((sum, row) => sum + row.amount, 0);
    checks.push({ month, source, calculated, difference: calculated - source });
    if (!displayedMonths.includes(month)) continue;
    for (const row of ranked) {
      const group = groups.get(row.name) || { name: row.name, values: new Map<number, number>() };
      group.values.set(month, row.amount);
      groups.set(row.name, group);
    }
  }
  const result = [...groups.values()].map(group => ({ name: group.name,
    amounts: displayedMonths.map(month => fields.some(field => field.month === month) ? group.values.get(month) ?? 0 : null),
    total: displayedMonths.reduce((sum, month) => sum + (group.values.get(month) || 0), 0) }));
  return { rows: result.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "ar")), checks };
}

export function customerGroupProfitMatrix(reports: { month: number;
  rows: Record<string, string | number | null>[] }[], displayedMonths: number[]) {
  const groups = new Map<string, { name: string; currency: string; values: Map<number, number>; sales: number }>();
  const checks: { month: number; source: number | null; calculated: number; difference: number | null;
    currency: string | null }[] = [];
  for (const report of reports) {
    const ranked = customerGroupProfitRanking(report.rows);
    const currencies = [...new Set(ranked.map(row => row.currency))];
    const totalRow = report.rows.find(row => String(row.customer_group).toLowerCase() === "total");
    const source = currencies.length <= 1 && totalRow?.gross_profit !== null &&
      totalRow?.gross_profit !== undefined ? Number(totalRow.gross_profit) : null;
    const calculated = ranked.reduce((sum, row) => sum + row.amount, 0);
    if (source !== null && (!Number.isFinite(source) || Math.abs(calculated - source) > 0.01))
      throw new Error("إجمالي الربحية لا يطابق تفاصيل تقرير ERPNext.");
    checks.push({ month: report.month, source, calculated,
      difference: source === null ? null : calculated - source, currency: currencies.length === 1 ? currencies[0] : null });
    for (const row of ranked) {
      const key = `${row.currency}\u0000${row.name}`;
      const group = groups.get(key) || { name: row.name, currency: row.currency,
        values: new Map<number, number>(), sales: 0 };
      group.values.set(report.month, (group.values.get(report.month) || 0) + row.amount);
      group.sales += row.sales;
      groups.set(key, group);
    }
  }
  const result = [...groups.values()].map(group => ({ name: group.name, currency: group.currency,
    sales: group.sales,
    amounts: displayedMonths.map(month => reports.some(report => report.month === month) ? group.values.get(month) ?? 0 : null),
    total: displayedMonths.reduce((sum, month) => sum + (group.values.get(month) || 0), 0) }));
  return { rows: result.sort((a, b) => a.currency.localeCompare(b.currency) || b.total - a.total ||
    a.name.localeCompare(b.name, "ar")), checks };
}

function dateParts(iso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error("تاريخ التقرير غير صحيح.");
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) throw new Error("تاريخ التقرير غير صحيح.");
  return date;
}

export function shiftMonthClamped(iso: string, months: number) {
  const date = dateParts(iso);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target.toISOString().slice(0, 10);
}

export function previousMonthToDate(to: string) {
  const previousTo = shiftMonthClamped(to, -1);
  return { from: `${previousTo.slice(0, 7)}-01`, to: previousTo };
}

export function stockValue(row: { bal_val?: string | number | null; stock_value?: string | number | null }) {
  const value = row.bal_val ?? row.stock_value;
  if (value === null || value === undefined || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

export function sortStockRows<T extends { bal_val?: string | number | null; stock_value?: string | number | null;
  bal_qty?: string | number | null; actual_qty?: string | number | null; stock_uom?: string | null }>(rows: T[], hasAllValues: boolean) {
  return [...rows].sort((a, b) => hasAllValues ? (stockValue(b) ?? 0) - (stockValue(a) ?? 0) :
    String(a.stock_uom || "").localeCompare(String(b.stock_uom || ""), "ar") ||
      Number(b.bal_qty ?? b.actual_qty ?? 0) - Number(a.bal_qty ?? a.actual_qty ?? 0));
}

export type DormantItem = { code: string; name: string; unit: string; qty: number; netSold: number | null;
  availableSince: string | null; lastSale: string | null; issues: string[] };

export function dormantItemsByUnit<T extends DormantItem>(items: T[], from: string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    if (!(item.qty > 0) || item.netSold === null || Math.abs(item.netSold) > 0.000001 ||
      !item.availableSince || item.availableSince > from ||
      (item.lastSale !== null && item.lastSale >= from) || item.issues.length || !item.unit) continue;
    const group = groups.get(item.unit);
    if (group) group.push(item);
    else groups.set(item.unit, [item]);
  }
  for (const group of groups.values()) group.sort((a, b) => b.qty - a.qty || a.code.localeCompare(b.code));
  return new Map([...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])));
}
