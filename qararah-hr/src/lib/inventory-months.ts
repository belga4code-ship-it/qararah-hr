import type { InventoryRawRow } from "./inventory-analysis";

export type InventoryMonth = { month: string; from: string; to: string };
export type MonthlyInventorySnapshot = InventoryMonth & {
  stock: InventoryRawRow[]; ledger: InventoryRawRow[]; sales: InventoryRawRow[];
  fetchedAt: string;
};

const day = 86400000;
const validDate = (value: string) => /^20\d{2}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const quantity = (value: unknown) => value === null || value === undefined || value === "" ? null :
  Number.isFinite(Number(value)) ? Number(value) : null;
const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.000001, Math.abs(b) * 0.000001);
const key = (row: InventoryRawRow) => `${String(row.item_code || "")}\u0000${String(row.warehouse || "")}`;

export function calendarPeriodStart(to: string, months: number) {
  if (!validDate(to) || !Number.isInteger(months) || months < 1 || months > 24)
    throw new Error("عدد أشهر التحليل غير صالح.");
  const end = new Date(`${to}T00:00:00Z`);
  return new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months + 1, 1))
    .toISOString().slice(0, 10);
}

export function inventoryMonths(from: string, to: string): InventoryMonth[] {
  if (!validDate(from) || !validDate(to) || from > to || (Date.parse(to) - Date.parse(from)) / day > 732)
    throw new Error("الفترة الشهرية غير صالحة.");
  const months: InventoryMonth[] = [];
  let cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`);
  while (cursor.toISOString().slice(0, 10) <= to) {
    const month = cursor.toISOString().slice(0, 7);
    const last = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    months.push({ month, from: from > `${month}-01` ? from : `${month}-01`, to: to < last ? to : last });
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }
  return months;
}

export function combineMonthlyInventory(snapshots: MonthlyInventorySnapshot[], from: string, to: string) {
  const expected = inventoryMonths(from, to);
  if (snapshots.length !== expected.length || snapshots.some((snapshot, index) =>
    snapshot.month !== expected[index].month || snapshot.from !== expected[index].from ||
    snapshot.to !== expected[index].to)) throw new Error("الأشهر المحفوظة لا تغطي الفترة المطلوبة بالكامل.");
  const problems: string[] = [];
  const monthlyMaps = snapshots.map(snapshot => {
    const map = new Map<string, InventoryRawRow>();
    for (const row of snapshot.stock) {
      if (!row.item_code) continue;
      if (!row.warehouse || quantity(row.bal_qty) === null || quantity(row.bal_val) === null)
        throw new Error(`بيانات الرصيد غير مكتملة في ${snapshot.month}.`);
      const id = key(row);
      if (map.has(id)) throw new Error(`تكرار الصنف والمستودع في نسخة ${snapshot.month}.`);
      map.set(id, row);
    }
    if (!map.size) throw new Error(`نسخة الرصيد فارغة في ${snapshot.month}.`);
    return map;
  });
  for (let index = 1; index < monthlyMaps.length; index++) {
    const previous = monthlyMaps[index - 1], current = monthlyMaps[index];
    for (const id of new Set([...previous.keys(), ...current.keys()])) {
      const closing = quantity(previous.get(id)?.bal_qty) ?? 0;
      const opening = quantity(current.get(id)?.opening_qty) ?? 0;
      if (!near(closing, opening)) problems.push(`رصيد ${id.replace("\u0000", " / ")} لا يتصل بين ${snapshots[index - 1].month} و${snapshots[index].month}.`);
    }
  }
  const allKeys = new Set(monthlyMaps.flatMap(map => [...map.keys()]));
  const stock = [...allKeys].map(id => {
    const first = monthlyMaps[0].get(id);
    const last = monthlyMaps.at(-1)!.get(id);
    const template = last ?? [...monthlyMaps].reverse().map(map => map.get(id)).find(Boolean)!;
    const sum = (field: string) => monthlyMaps.reduce((total, map) => total + (quantity(map.get(id)?.[field]) ?? 0), 0);
    return { ...template, opening_qty: quantity(first?.opening_qty) ?? 0,
      opening_val: quantity(first?.opening_val) ?? 0,
      in_qty: sum("in_qty"), in_val: sum("in_val"), out_qty: sum("out_qty"), out_val: sum("out_val"),
      bal_qty: quantity(last?.bal_qty) ?? 0, bal_val: quantity(last?.bal_val) ?? 0 };
  });
  return { stock, ledger: snapshots.flatMap(snapshot => snapshot.ledger),
    sales: snapshots.flatMap(snapshot => snapshot.sales), problems };
}
