import test from "node:test";
import assert from "node:assert/strict";
import { branchChoice, branchDetailRequest, branchMenu } from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import { branchlessReportRequest, resolveReportCommand, branchComparisonScope } from "../src/lib/whatsapp-report-policy.ts";
import { branchMetrics, buildRegionalSummary, canConfirmCompanyCurrency } from "../src/lib/whatsapp-regional-report.ts";

const doc = (key, rows, extra = {}) => ({ key, title: key, branchId: "sabaa", branch: "السبعة", period: "2026-12", source: "ERPNext", updatedAt: "2026-12-23", summary: [], columns: [], rows, ...extra });
test("branch and region menu preserves report zero and supports report periods", () => {
  assert.deepEqual(branchChoice("١١").ids, ["sabaa", "wadi_al_rabee", "ain_zara"]);
  assert.deepEqual(branchChoice("12").ids, ["enbaak", "tameer", "gr"]);
  assert.deepEqual(branchChoice("1").ids, ["holding"]);
  assert.equal(branchDetailRequest("تفاصيل الجي آر").id, "gr");
  assert.equal(branchDetailRequest("تفاصيل 1"), null);
  assert.equal(branchlessReportRequest("0"), null);
  assert.equal(branchlessReportRequest("7").key, "branch_comparison");
  assert.equal(branchlessReportRequest("10 شهر 11").key, "customer_group_collections");
  assert.equal(branchlessReportRequest("8 2025").key, "customer_group_sales");
  assert.equal(branchlessReportRequest("1 السبعة"), null);
  assert.match(branchMenu(["sabaa", "wadi_al_rabee", "ain_zara"], "المخزون"), /11\. جميع فروع طرابلس/);
  assert.doesNotMatch(branchMenu(["sabaa", "ain_zara"], "المخزون"), /11\. جميع فروع طرابلس/);
});
test("regional sales totals are grouped by verified company currency", () => {
  const sales = (id, currency, n) => ({ id, label: id, currency, source: "ERPNext", document: doc("sales_today", [["المبيعات", n]]) });
  const result = buildRegionalSummary("طرابلس", "sales_today", [sales("a", "LYD", 100.9), sales("b", "USD", 200.8), sales("c", "LYD", 50.4)], ["p1", "p2", "p3"]);
  assert.match(result.text, /المبيعات LYD: 151/); assert.match(result.text, /المبيعات USD: 200/);
  assert.doesNotMatch(result.text, /المبيعات LYD: 351/);
  assert.deepEqual(result.document.retryPermissions, ["p1", "p2", "p3"]);
  assert.equal(result.document.rows.length, 3);
});
test("unavailable branch and unconfirmed currency do not become complete totals", () => {
  const doc1 = doc("sales_today", [["المبيعات", 100]]);
  const result = buildRegionalSummary("طرابلس", "sales_today", [
    { id: "a", label: "أ", currency: "LYD", source: "ERPNext", document: doc1 },
    { id: "b", label: "ب", currency: null, source: "ERPNext", document: doc1 },
    { id: "c", label: "ج", currency: null, source: null, document: null },
  ], ["p1", "p2", "p3"]);
  assert.match(result.text, /100.*جزئي/); assert.match(result.text, /ج.*غير متاح/);
  assert.match(result.text, /عملة غير مؤكدة/); assert.match(result.text, /تقرير غير مكتمل/);
});
test("collections aggregate by currency and retain missing receipt data", () => {
  const collections = doc("customer_group_collections", [["أ", "LYD", 100, null, 80, 0], ["ب", "LYD", 50, null, 20, 0]]);
  const metrics = branchMetrics(collections, null);
  assert.equal(metrics.find(x => x.name === "المبيعات").value, 150);
  assert.equal(metrics.find(x => x.name === "التحصيل").value, null);
  assert.equal(metrics.find(x => x.name === "المديونية").value, 100);
  const result = buildRegionalSummary("مصراتة", "customer_group_collections", [
    { id: "a", label: "أ", currency: null, source: "ERPNext", document: collections },
    { id: "b", label: "ب", currency: null, source: null, document: null },
  ], ["p1", "p2"]);
  assert.match(result.text, /التحصيل LYD: غير متاح/); assert.match(result.text, /المديونية LYD: 100.*جزئي/);
});
test("receivable totals use all debtor totals rather than the truncated top list", () => {
  const d = doc("receivables", [["عميل", "A", 50, "LYD", null]], { audit: { sourceReport: "ERPNext", method: "", checks: [{ period: "", sourceTotal: null, calculatedTotal: 1000, difference: null, currency: "LYD" }], notes: [] } });
  assert.equal(branchMetrics(d, "LYD")[0].value, 1000);
});

test("fallback sales never borrow a live company currency when the current sales source is a snapshot", () => {
  const month = doc("sales_month", [["الشهر الحالي", "a", "b", 100, "Google Drive"], ["الشهر السابق", "a", "b", 90, "ERPNext"]]);
  assert.equal(canConfirmCompanyCurrency("sales_month", "ERPNext + Google Drive", month), false);
  const manager = doc("branch_manager", [["المبيعات", 100, "عملة الشركة", "Google Drive", "date"]]);
  assert.equal(canConfirmCompanyCurrency("branch_manager", "ERPNext + Google Drive", manager), false);
  assert.equal(canConfirmCompanyCurrency("sales_today", "ERPNext", doc("sales_today", [])), true);
});

test("explicit branch names accept الرئيسي and الجي آر without changing canonical permissions", () => {
  const commands = [
    { phrase: "مخزون قرارة القابضة", report_key: "stock", branch_id: "holding", enabled: true },
    { phrase: "مخزون الحامية", report_key: "stock", branch_id: "gr", enabled: true },
    { phrase: "تحصيل مجموعات العملاء الحامية", report_key: "customer_group_collections", branch_id: "gr", enabled: true }];
  const user = { enabled: true, branch_id: "holding", allowed_commands: commands.map(c => c.phrase) };
  assert.equal(resolveReportCommand(user, "1 الرئيسي", commands)?.branch_id, "holding");
  assert.equal(resolveReportCommand(user, "1 الجي آر", commands)?.branch_id, "gr");
  assert.equal(resolveReportCommand(user, "10 الجي ار شهر 11", commands)?.branch_id, "gr");
});

test("report 7 can select an explicit branch without changing management permission", () => {
 const command = { phrase: "مقارنة الفروع", report_key: "branch_comparison", branch_id: "holding", enabled: true };
 const user = { enabled: true, branch_id: "holding", allowed_commands: [command.phrase] };
 assert.equal(resolveReportCommand(user, "7 السبعة", [command]), command);
 assert.equal(branchComparisonScope("7 السبعة").id, "sabaa");
 assert.equal(resolveReportCommand(user, "7 فرع غير موجود", [command]), null);
});
