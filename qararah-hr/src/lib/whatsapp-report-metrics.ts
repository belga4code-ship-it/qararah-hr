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
