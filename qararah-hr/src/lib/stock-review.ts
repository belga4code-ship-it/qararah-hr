import type { StockResult, StockRow } from "./erpnext-stock";
import type { ItemPrices } from "./stock-invoice-prices";

export function combineBalances(parts: { id: string; data: StockResult }[]): StockResult {
  const columns = new Map(parts.flatMap(({ data }) => data.columns.map(c => [c.fieldname, c] as const)));
  return {
    branch: "جميع الفروع",
    fetchedAt: parts.map(p => p.data.fetchedAt).sort()[0],
    columns: [{ fieldname: "_branch", label: "الفرع" }, ...columns.values()],
    rows: parts.flatMap(({ id, data }) => data.rows.map(row => ({ ...row, _branchId: id, _branch: data.branch }))),
  };
}

export function priceKey(branch: string, code: string) {
  return JSON.stringify([branch, code]);
}

export function reviewBalance(rows: StockRow[], to: string, prices: (row: StockRow) => ItemPrices | undefined) {
  const stale: StockRow[] = [], never: StockRow[] = [];
  let pending = 0, failed = 0, missingValue = 0, value = 0;
  const cutoff = Date.parse(to) - 120 * 86400000;
  for (const row of rows) {
    if (!(Number(row.bal_qty) > 0)) continue;
    const sale = prices(row)?.sale;
    if (sale === undefined) { pending++; continue; }
    if (sale === "error") { failed++; continue; }
    if (sale === null) { never.push(row); continue; }
    const date = Date.parse(sale.date);
    if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== sale.date || sale.date > to) {
      failed++; continue;
    }
    if (date >= cutoff) continue;
    stale.push(row);
    if (String(row.bal_val ?? "").trim() && Number.isFinite(Number(row.bal_val))) value += Number(row.bal_val);
    else missingValue++;
  }
  return { stale, never, value, missingValue, pending, failed };
}

function total(rows: StockRow[], field: "bal_qty" | "bal_val") {
  let sum = 0;
  for (const row of rows) {
    const raw = row[field];
    if (!String(raw ?? "").trim() || !Number.isFinite(Number(raw))) return null;
    sum += Number(raw);
  }
  return sum;
}

export function compareStock(rows: StockRow[], unitOf: (row: StockRow) => string) {
  const items = new Map<string, { code: string; unit: string; rows: StockRow[] }>();
  for (const row of rows) {
    const code = String(row.item_code ?? "");
    const unit = unitOf(row);
    const key = JSON.stringify([code, unit]);
    const item = items.get(key) ?? { code, unit, rows: [] };
    item.rows.push(row);
    items.set(key, item);
  }
  return [...items].map(([key, item]) => {
    const branches = new Map<string, StockRow[]>();
    for (const row of item.rows) {
      const id = String(row._branchId ?? "");
      const entries = branches.get(id) ?? [];
      entries.push(row);
      branches.set(id, entries);
    }
    const balances = [...branches].map(([id, entries]) => ({
      id, entries, quantity: total(entries, "bal_qty"), value: total(entries, "bal_val"),
    })).sort((a, b) => (b.quantity ?? -Infinity) - (a.quantity ?? -Infinity));
    return {
      key, code: item.code, unit: item.unit, balances,
      name: item.rows.find(row => row.item_name)?.item_name ?? "صنف بدون اسم",
      quantity: total(item.rows, "bal_qty"), value: total(item.rows, "bal_val"),
    };
  });
}
