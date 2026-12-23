import { test } from "node:test";
import assert from "node:assert/strict";
import { canRunCommand, helpMenu, isNumericReportCommand, needsBranchSelection, parseCustomerGroupCommand, resolveReportCommand } from "../src/lib/whatsapp-report-policy.ts";
import { formatGroupCollections, sortCollectionsBySales } from "../src/lib/whatsapp-group-collections.ts";
import { customerGroupPeriod } from "../src/lib/whatsapp-report-metrics.ts";

const commands = [
  { phrase: "تحصيل مجموعات العملاء السبعة", report_key: "customer_group_collections", branch_id: "sabaa", enabled: true },
  { phrase: "تحصيل مجموعات العملاء انباك", report_key: "customer_group_collections", branch_id: "enbaak", enabled: true },
  { phrase: "تحليل مبيعات مجموعات العملاء السبعة", report_key: "customer_group_sales", branch_id: "sabaa", enabled: true },
];
const manager = { enabled: true, branch_id: "sabaa", allowed_commands: [commands[0].phrase, commands[2].phrase] };
test("command 10 uses the correct branch, dates, permission, and leaves 8 and attendance syntax alone", () => {
  assert.equal(resolveReportCommand(manager, "10", commands)?.report_key, "customer_group_collections");
  assert.equal(resolveReportCommand(manager, "١٠ شهر ١١ ٢٠٢٥", commands)?.report_key, "customer_group_collections");
  assert.deepEqual(parseCustomerGroupCommand("10 السبعة شهر 11 2025"), { number: "10", branchId: "sabaa", year: 2025, month: 11, months: null });
  assert.equal(parseCustomerGroupCommand("10 شهور 1 2"), null);
  assert.equal(canRunCommand(manager, resolveReportCommand(manager, "10 انباك", commands)), false);
  assert.equal(canRunCommand({ ...manager, allowed_commands: [commands[2].phrase] }, resolveReportCommand(manager, "10", commands)), false);
  assert.equal(resolveReportCommand(manager, "8", commands)?.report_key, "customer_group_sales");
  assert.equal(isNumericReportCommand("10"), true);
  assert.equal(isNumericReportCommand("١٠"), true);
  assert.equal(needsBranchSelection({ ...manager, branch_id: "holding" }, "10 2025"), true);
  assert.match(helpMenu(manager, commands), /10 للشهر الحالي/);
  assert.deepEqual(customerGroupPeriod("2026-12-23", null), { from: "2026-12-01", to: "2026-12-23" });
  assert.deepEqual(customerGroupPeriod("2026-12-23", 2025), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(customerGroupPeriod("2026-12-23", 2025, 11), { from: "2025-11-01", to: "2025-11-30" });
});

test("report includes every group and keeps missing receipts and credits distinct", () => {
  const report = { branch: "السبعة", branchId: "sabaa", company: "c", year: 2026, asOf: "2026-12-23", fetchedAt: "2026-12-23T10:00:00Z",
    receiptsAvailable: false, receiptSource: "Payment Entry", warnings: ["تعذر قراءة الإيصالات"], rows: [
      { group: "أ", currency: "LYD", totalInvoiced: 100, totalCashReceived: null, closingDebt: 50, closingCredit: 10 },
      { group: "ب", currency: "USD", totalInvoiced: 30, totalCashReceived: null, closingDebt: 20, closingCredit: 0 },
    ] };
  const result = formatGroupCollections(report, "2026-12-01");
  assert.equal(result.document.rows.length, 2);
  assert.equal(result.document.rows[0][3], null);
  assert.match(result.text, /التحصيل غير محسوب/);
  assert.match(result.text, /رصيد دائن منفصل/);
  assert.match(result.text, /USD/);
});

test("group collections amounts drop decimal digits without rounding while the source stays exact", () => {
  const row = { group: "أ", currency: "LYD", totalInvoiced: 88.9, totalCashReceived: 22.75, closingDebt: 55.5, closingCredit: 1.7 };
  const report = { branch: "السبعة", branchId: "sabaa", company: "c", year: 2026, asOf: "2026-12-23", fetchedAt: "2026-12-23T10:00:00Z", receiptsAvailable: true, receiptSource: "Payment Entry", warnings: [], rows: [row] };
  const output = formatGroupCollections(report, "2026-12-01");
  assert.deepEqual(output.document.rows[0], ["أ", "LYD", 88.9, 22.75, 55.5, 1.7]);
  assert.equal(row.totalInvoiced, 88.9);
  assert.match(output.text, /بدون كسور/);
});

test("collection groups rank by actual sales within currency, without mutating the source", () => {
  const source = [{ group: "low", currency: "LYD", totalInvoiced: 88.1 },
    { group: "usd", currency: "USD", totalInvoiced: 999 },
    { group: "high", currency: "LYD", totalInvoiced: 88.9 },
    { group: "middle", currency: "LYD", totalInvoiced: 88.5 }];
  const sorted = sortCollectionsBySales(source);
  assert.deepEqual(sorted.filter(row => row.currency === "LYD").map(row => row.group), ["high", "middle", "low"]);
  assert.equal(source[0].group, "low");
});

test("text and document share descending sales order within each currency", () => {
  const row = (group, value) => ({ group, currency: "LYD", totalInvoiced: value, totalCashReceived: 10, closingDebt: 20, closingCredit: 0 });
  const report = { branch: "السبعة", branchId: "sabaa", company: "c", year: 2026, asOf: "2026-12-23", fetchedAt: "2026-12-23T10:00:00Z", receiptsAvailable: true, receiptSource: "Payment Entry", warnings: [], rows: [row("أقل", 10.1), row("أعلى", 20.9)] };
  const output = formatGroupCollections(report, "2026-12-01");
  assert.deepEqual(output.document.rows.map(row => row[0]), ["أعلى", "أقل"]);
  assert.ok(output.text.indexOf("1. أعلى") < output.text.indexOf("2. أقل"));
  assert.doesNotMatch(output.text, /20\.9|10\.1/);
});
