import { combineMonthlyInventory, inventoryMonths } from "../src/lib/inventory-months.ts";

const from = process.argv[2] || "2026-10-01";
const to = process.argv[3] || "2026-11-30";
const base = process.env.ERPNEXT_URL;
const company = process.env.ERPNEXT_COMPANY;
const key = process.env.ERPNEXT_API_KEY;
const secret = process.env.ERPNEXT_API_SECRET;
if (!base || !company || !key || !secret) throw new Error("ERPNext connection is missing.");

async function stock(start, end) {
  const url = new URL("/api/method/frappe.desk.query_report.run", base);
  url.searchParams.set("report_name", "Stock Balance");
  url.searchParams.set("ignore_prepared_report", "1");
  url.searchParams.set("filters", JSON.stringify({ company, from_date: start, to_date: end,
    include_zero_stock_items: 1 }));
  const response = await fetch(url, { headers: { Authorization: `token ${key}:${secret}` },
    signal: AbortSignal.timeout(180000) });
  const body = await response.json();
  if (!response.ok || !Array.isArray(body.message?.result)) throw new Error(`Stock Balance ${start}: ${response.status}`);
  return body.message.result;
}
const months = inventoryMonths(from, to);
const snapshots = [];
for (const period of months) snapshots.push({ ...period, stock: await stock(period.from, period.to),
  ledger: [], sales: [], fetchedAt: new Date().toISOString() });
const combined = combineMonthlyInventory(snapshots, from, to);
const direct = await stock(from, to);
const sum = (rows, field) => rows.reduce((total, row) => total + Number(row[field] || 0), 0);
const byKey = rows => new Map(rows.map(row => [`${row.item_code}\u0000${row.warehouse}`, row]));
const derived = byKey(combined.stock), official = byKey(direct);
const qtyDifferences = [...new Set([...derived.keys(), ...official.keys()])].filter(id =>
  Math.abs(Number(derived.get(id)?.bal_qty || 0) - Number(official.get(id)?.bal_qty || 0)) > 0.00001);
console.log(JSON.stringify({ from, to, months: months.length, monthlyRows: snapshots.map(item => item.stock.length),
  combinedRows: combined.stock.length, directRows: direct.length,
  officialValue: sum(direct, "bal_val"), combinedValue: sum(combined.stock, "bal_val"),
  officialIn: sum(direct, "in_qty"), combinedIn: sum(combined.stock, "in_qty"),
  officialOut: sum(direct, "out_qty"), combinedOut: sum(combined.stock, "out_qty"),
  qtyDifferences: qtyDifferences.length, continuityProblems: combined.problems.slice(0, 10),
  continuityProblemCount: combined.problems.length }, null, 2));
