import { analyzeInventory } from "../src/lib/inventory-analysis.ts";

const from = process.argv[2] || "2026-06-18";
const to = process.argv[3] || "2026-12-18";
const base = process.env.ERPNEXT_URL;
const company = process.env.ERPNEXT_COMPANY;
if (!base || !company || !process.env.ERPNEXT_API_KEY || !process.env.ERPNEXT_API_SECRET)
  throw new Error("ERPNext environment variables are missing.");
async function report(name, start = from, end = to) {
  const url = new URL("/api/method/frappe.desk.query_report.run", base);
  url.searchParams.set("report_name", name);
  url.searchParams.set("ignore_prepared_report", "1");
  url.searchParams.set("filters", JSON.stringify({ company, from_date: start, to_date: end,
    ...(name === "Stock Balance" ? { include_zero_stock_items: 1 } : {}) }));
  const response = await fetch(url, { headers: { Authorization: `token ${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}` },
    signal: AbortSignal.timeout(180000) });
  const body = await response.json();
  if (!response.ok || !Array.isArray(body.message?.result))
    throw new Error(`${name}: HTTP ${response.status}, ${body.exc_type || "invalid report"}`);
  return body.message.result;
}
async function historical(name) {
  if ((Date.parse(to) - Date.parse(from)) / 86400000 <= 184) return report(name);
  const chunks = [];
  for (let start = Date.parse(from); start <= Date.parse(to); start += 92 * 86400000) {
    chunks.push([new Date(start).toISOString().slice(0, 10),
      new Date(Math.min(Date.parse(to), start + 91 * 86400000)).toISOString().slice(0, 10)]);
  }
  const rows = [];
  for (let offset = 0; offset < chunks.length; offset += 3) {
    const group = await Promise.all(chunks.slice(offset, offset + 3).map(([a, b]) => report(name, a, b)));
    rows.push(...group.flat());
  }
  return rows;
}
async function ledgerEntries() {
  const rows = [];
  for (let offset = 0; offset < 100000; offset += 1000) {
    const url = new URL("/api/resource/Stock%20Ledger%20Entry", base);
    url.searchParams.set("fields", JSON.stringify(["name", "item_code", "warehouse", "actual_qty", "posting_date", "posting_time", "voucher_type", "voucher_no", "is_cancelled", "qty_after_transaction"]));
    url.searchParams.set("filters", JSON.stringify([["company", "=", company], ["posting_date", ">=", from],
      ["posting_date", "<=", to], ["is_cancelled", "=", 0]]));
    url.searchParams.set("order_by", "posting_date asc, posting_time asc, name asc");
    url.searchParams.set("limit_page_length", "1000"); url.searchParams.set("limit_start", String(offset));
    const response = await fetch(url, { headers: { Authorization: `token ${process.env.ERPNEXT_API_KEY}:${process.env.ERPNEXT_API_SECRET}` },
      signal: AbortSignal.timeout(60000) });
    const body = await response.json();
    if (!response.ok || !Array.isArray(body.data)) throw new Error(`Stock Ledger Entry: HTTP ${response.status}`);
    rows.push(...body.data);
    if (body.data.length < 1000) return rows;
  }
  throw new Error("Stock Ledger Entry pagination limit exceeded");
}
const [stock, ledger, sales] = await Promise.all([report("Stock Balance"), ledgerEntries(),
  historical("Item-wise Sales Register")]);
const output = analyzeInventory([{ id: "enbaak", name: "انباك", stock, ledger, sales,
  source: { kind: "live", fetchedAt: new Date().toISOString(), asOf: to } }],
{ from, to, oldDollar: 7, currentDollar: 11.5, loadingPercent: 0, slowPercent: 10, targetCoverageMonths: 2 });
const byStatus = Object.fromEntries([...new Set(output.items.map(item => item.status))].map(status =>
  [status, output.items.filter(item => item.status === status).length]));
const issueKinds = Object.fromEntries([...new Set(output.items.flatMap(item => item.issues))].map(issue =>
  [issue, output.items.filter(item => item.issues.includes(issue)).length]));
const deltaByCode = new Map();
for (const row of ledger) if (row.item_code) deltaByCode.set(String(row.item_code),
  (deltaByCode.get(String(row.item_code)) || 0) + Number(row.actual_qty || 0));
const balances = new Map();
for (const row of stock) if (row.item_code) {
  const code = String(row.item_code);
  const old = balances.get(code) || { opening: 0, closing: 0 };
  old.opening += Number(row.opening_qty || 0); old.closing += Number(row.bal_qty || 0);
  balances.set(code, old);
}
const movementDifferences = [...balances].map(([code, value]) => ({ code,
  difference: value.opening + (deltaByCode.get(code) || 0) - value.closing }))
  .filter(row => Math.abs(row.difference) > 0.00001).sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
const issueWarehouseDetails = output.items.filter(item => item.issues.length).map(item => ({ code: item.code,
  warehouses: stock.filter(row => String(row.item_code) === item.code).map(row => ({
    warehouse: row.warehouse, opening: row.opening_qty, closing: row.bal_qty,
    ledgerDelta: ledger.filter(entry => String(entry.item_code) === item.code && entry.warehouse === row.warehouse)
      .reduce((sum, entry) => sum + Number(entry.actual_qty || 0), 0),
  })),
}));
console.log(JSON.stringify({ from, to, rows: { stock: stock.length, ledger: ledger.length, sales: sales.length },
  summary: output.summary, byStatus, issues: output.items.filter(item => item.issues.length).length, issueKinds,
  issueItems: output.items.filter(item => item.issues.length).map(item => ({ code: item.code, issues: item.issues })),
  issueWarehouseDetails,
  rawActualQtyDifferences: { count: movementDifferences.length, first: movementDifferences.slice(0, 8) } }, null, 2));
