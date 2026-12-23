import { analyzeCustomerCollectionDetails } from "../src/lib/customer-group-detail.ts";
import { analyzeCustomerGroupCollections } from "../src/lib/customer-group-collections.ts";

const base = process.env.ERPNEXT_URL;
const company = process.env.ERPNEXT_COMPANY;
const key = process.env.ERPNEXT_API_KEY;
const secret = process.env.ERPNEXT_API_SECRET;
const period = process.argv[2] || "2026-01";
if (!base || !company || !key || !secret || !/^20\d{2}(-((0[1-9]|1[0-2])))?$/.test(period))
  throw new Error("حدد شهرًا أو سنة صحيحة واضبط متغيرات ERPNext في البيئة.");
const current = new Date().toISOString().slice(0, 10);
const selectedMonths = period.length === 4
  ? Array.from({ length: 12 }, (_, index) => `${period}-${String(index + 1).padStart(2, "0")}`)
    .filter(month => `${month}-01` <= current)
  : [period];
const bounds = selectedMonths.map(month => {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  return { month, from: `${month}-01`, to: last < current ? last : current };
});
const first = bounds[0].from;
const to = bounds.at(-1).to;
async function get(url) {
  const response = await fetch(url, { headers: { Authorization: `token ${key}:${secret}` },
    signal: AbortSignal.timeout(90000) });
  const body = await response.json();
  if (!response.ok) throw new Error(`ERPNext HTTP ${response.status}`);
  return body;
}
async function ledger(from, through) {
  const url = new URL("/api/method/frappe.desk.query_report.run", base);
  url.searchParams.set("report_name", "Garrara Customer Ledger Summary");
  url.searchParams.set("ignore_prepared_report", "1");
  url.searchParams.set("filters", JSON.stringify({ company, from_date: from, to_date: through }));
  const body = await get(url);
  if (!Array.isArray(body.message?.result)) throw new Error("تقرير العملاء غير مكتمل.");
  return body.message.result;
}
async function resource(kind, fields, filters) {
  const rows = [];
  for (let offset = 0; offset < 20000; offset += 500) {
    const url = new URL(`/api/resource/${kind}`, base);
    url.searchParams.set("fields", JSON.stringify(fields));
    if (filters) url.searchParams.set("filters", JSON.stringify(filters));
    url.searchParams.set("limit_page_length", "500");
    url.searchParams.set("limit_start", String(offset));
    const body = await get(url);
    if (!Array.isArray(body.data)) throw new Error(`${kind} غير مكتمل.`);
    rows.push(...body.data);
    if (body.data.length < 500) return rows;
  }
  throw new Error(`${kind} تجاوز حد القراءة.`);
}
const [customers, payments] = await Promise.all([
  resource("Customer", ["name", "customer_group"]),
  resource("Payment%20Entry", ["name", "party", "posting_date", "paid_amount", "paid_from_account_currency"],
    [["company", "=", company], ["posting_date", ">=", first], ["posting_date", "<=", to],
      ["payment_type", "=", "Receive"], ["party_type", "=", "Customer"], ["docstatus", "=", 1]]),
]);
const snapshots = [];
for (let offset = 0; offset < bounds.length; offset += 3)
  snapshots.push(...await Promise.all(bounds.slice(offset, offset + 3).map(async item => ({
    month: item.month, to: item.to, rows: await ledger(item.from, item.to),
  }))));
const groups = new Map(customers.filter(row => row.name && row.customer_group)
  .map(row => [String(row.name), String(row.customer_group)]));
const receipts = payments.map(row => ({ name: String(row.name), party: String(row.party),
  posting_date: String(row.posting_date), paid_amount: Number(row.paid_amount),
  paid_from_account_currency: String(row.paid_from_account_currency || "") }));
const result = analyzeCustomerGroupCollections(snapshots, receipts, groups);
const detail = analyzeCustomerCollectionDetails(snapshots, receipts, groups);
const mismatches = result.rows.filter(group => {
  const rows = detail.filter(row => row.group === group.group && row.currency === group.currency);
  const sum = key => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
  return Math.abs(sum("invoiced") - group.totalInvoiced) > 0.01 ||
    Math.abs(sum("closingDebt") - group.closingDebt) > 0.01 ||
    Math.abs(sum("closingCredit") - group.closingCredit) > 0.01 ||
    Math.abs(sum("cashReceived") - (group.totalCashReceived ?? 0)) > 0.01;
});
if (mismatches.length) throw new Error("تفاصيل العملاء لا تطابق ملخص المجموعات.");
const otherChanges = result.rows.filter(row => row.months.some(month => Math.abs(month.otherChanges) > 0.01)).length;
console.log(JSON.stringify({ branch: "enbaak", period, to, months: snapshots.length,
  ledgerRows: snapshots.reduce((sum, item) => sum + item.rows.length, 0), receipts: receipts.length,
  groupsAndCurrencies: result.rows.length, customerDetailRows: detail.length, mismatchedGroups: mismatches.length, groupsWithOtherChanges: otherChanges,
  warnings: result.warnings }, null, 2));
