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
