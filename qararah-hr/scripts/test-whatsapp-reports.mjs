import assert from "node:assert/strict";
import test from "node:test";
import { allowedReportCommands, canRunCommand, helpMenu, isHelpCommand, isNumericReportCommand, isReportAlias,
  needsBranchSelection, normalizeCommand, normalizePhone, parseCustomerGroupCommand, resolveReportCommand,
  topDebtorsByCurrency } from "../src/lib/whatsapp-report-policy.ts";
import { customerGroupPeriod, customerGroupProfitRanking, customerGroupSalesRanking, dormantItemsByUnit, previousMonthToDate, salesTotal, shiftMonthClamped, stockValue } from "../src/lib/whatsapp-report-metrics.ts";

const command = { phrase: "تقرير مدير فرع السبعة", branch_id: "sabaa", enabled: true };
test("unregistered and wrong-branch numbers cannot request a report", () => {
  assert.equal(canRunCommand(null, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "enbaak", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: false, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [] }, command), false);
});
test("debt ranking returns twenty positive customers per currency without mixing totals", () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ name: `عميل ${index}`, currency: "LYD", balance: index + 1 }));
  rows.push({ name: "عميل دولار", currency: "USD", balance: 50 }, { name: "رصيد دائن", currency: "LYD", balance: -10 });
  const groups = topDebtorsByCurrency(rows);
  assert.equal(groups.get("LYD")?.count, 25);
  assert.equal(groups.get("LYD")?.total, 325);
  assert.equal(groups.get("LYD")?.top.length, 20);
  assert.equal(groups.get("LYD")?.top[0].balance, 25);
  assert.equal(groups.get("USD")?.total, 50);
});
test("numbered menu stays within the sender's branch and grants", () => {
  const commands = [
    { phrase: "مخزون السبعة", report_key: "stock", branch_id: "sabaa", enabled: true },
    { phrase: "مديونية السبعة", report_key: "receivables", branch_id: "sabaa", enabled: true },
    { phrase: "مديونية انباك", report_key: "receivables", branch_id: "enbaak", enabled: true },
  ];
  const user = { enabled: true, branch_id: "sabaa", allowed_commands: ["مخزون السبعة", "مديونية السبعة"] };
  assert.equal(isNumericReportCommand("2 السبعة"), true);
  assert.equal(resolveReportCommand(user, "1", commands)?.phrase, "مخزون السبعة");
  assert.equal(resolveReportCommand(user, "2", commands)?.phrase, "مديونية السبعة");
  assert.equal(canRunCommand(user, resolveReportCommand(user, "2 انباك", commands)), false);
  assert.equal(resolveReportCommand(user, "1 انباك", commands), null);
  assert.match(helpMenu(user, commands), /2\. المديونية/);
  assert.doesNotMatch(helpMenu(user, commands), /انباك/);
  assert.equal(resolveReportCommand(null, "2", commands), null);
});
test("short Arabic report names use the sender's branch and remain scoped", () => {
  const commands = [
    { phrase: "مخزون السبعة", report_key: "stock", branch_id: "sabaa", enabled: true },
    { phrase: "مخزون انباك", report_key: "stock", branch_id: "enbaak", enabled: true },
    { phrase: "مديونية السبعة", report_key: "receivables", branch_id: "sabaa", enabled: true },
  ];
  const manager = { enabled: true, branch_id: "sabaa", allowed_commands: ["مخزون السبعة", "مديونية السبعة"] };
  const owner = { ...manager, branch_id: "holding", allowed_commands: commands.map(item => item.phrase) };
  assert.equal(isReportAlias("المخزون"), true);
  assert.equal(resolveReportCommand(manager, "المخزون", commands)?.phrase, "مخزون السبعة");
  assert.equal(resolveReportCommand(manager, "المديونية", commands)?.phrase, "مديونية السبعة");
  assert.equal(resolveReportCommand(owner, "المخزون", commands), null);
  assert.equal(needsBranchSelection(owner, "المخزون"), true);
  assert.equal(needsBranchSelection(owner, "1"), true);
  assert.equal(needsBranchSelection(owner, "7"), false);
  assert.equal(needsBranchSelection(manager, "1"), false);
  assert.equal(resolveReportCommand(owner, "المخزون السبعة", commands)?.phrase, "مخزون السبعة");
  assert.equal(canRunCommand(manager, resolveReportCommand(manager, "المخزون انباك", commands)), false);
  assert.equal(resolveReportCommand(null, "المخزون", commands), null);
  assert.equal(isReportAlias("السلام عليكم"), false);
});
test("options four through seven preserve branch boundaries", () => {
  const commands = [
    { phrase: "مبيعات اليوم السبعة", report_key: "sales_today", branch_id: "sabaa", enabled: true },
    { phrase: "مبيعات الشهر السبعة", report_key: "sales_month", branch_id: "sabaa", enabled: true },
    { phrase: "أصناف راكدة السبعة", report_key: "stagnant_stock", branch_id: "sabaa", enabled: true },
    { phrase: "مقارنة الفروع", report_key: "branch_comparison", branch_id: "holding", enabled: true },
  ];
  const manager = { enabled: true, branch_id: "sabaa", allowed_commands: commands.map(item => item.phrase) };
  const owner = { ...manager, branch_id: "holding" };
  assert.equal(resolveReportCommand(manager, "4", commands)?.report_key, "sales_today");
  assert.equal(resolveReportCommand(manager, "5 السبعة", commands)?.report_key, "sales_month");
  assert.equal(resolveReportCommand(manager, "6", commands)?.report_key, "stagnant_stock");
  assert.equal(resolveReportCommand(manager, "7", commands), null);
  assert.equal(canRunCommand(manager, resolveReportCommand(manager, "مقارنة الفروع", commands)), false);
  assert.equal(canRunCommand({ ...manager, allowed_commands: [...manager.allowed_commands, "مقارنة خاطئة"] },
    { phrase: "مقارنة خاطئة", report_key: "branch_comparison", branch_id: "sabaa", enabled: true }), false);
  assert.equal(resolveReportCommand(owner, "7", commands)?.report_key, "branch_comparison");
  assert.equal(resolveReportCommand(owner, "7 السبعة", commands), null);
  assert.match(helpMenu(owner, commands), /7\. مقارنة الفروع/);
  assert.doesNotMatch(helpMenu(manager, commands), /مقارنة الفروع/);
});
test("customer-group commands use month by default, year when supplied, and existing grants", () => {
  const commands = [
    { phrase: "تحليل مبيعات مجموعات العملاء السبعة", report_key: "customer_group_sales", branch_id: "sabaa", enabled: true },
    { phrase: "تحليل ربحية مجموعات العملاء السبعة", report_key: "customer_group_profit", branch_id: "sabaa", enabled: true },
    { phrase: "تحليل مبيعات مجموعات العملاء انباك", report_key: "customer_group_sales", branch_id: "enbaak", enabled: true },
  ];
  const manager = { enabled: true, branch_id: "sabaa", allowed_commands: commands.slice(0, 2).map(c => c.phrase) };
  const owner = { ...manager, branch_id: "holding", allowed_commands: commands.map(c => c.phrase) };
  assert.equal(resolveReportCommand(manager, "8", commands)?.report_key, "customer_group_sales");
  assert.equal(resolveReportCommand(manager, "9 2026", commands)?.report_key, "customer_group_profit");
  assert.deepEqual(parseCustomerGroupCommand("8"), { number: "8", branchId: null, year: null, month: null });
  assert.deepEqual(parseCustomerGroupCommand("8 11"), { number: "8", branchId: null, year: null, month: 11 });
  assert.deepEqual(parseCustomerGroupCommand("8 شهر 11"), { number: "8", branchId: null, year: null, month: 11 });
  assert.deepEqual(parseCustomerGroupCommand("8-2026"), { number: "8", branchId: null, year: 2026, month: null });
  assert.deepEqual(parseCustomerGroupCommand("9 السبعة شهر 11"),
    { number: "9", branchId: "sabaa", year: null, month: 11 });
  assert.equal(parseCustomerGroupCommand("8 شهر"), null);
  assert.equal(resolveReportCommand(manager, "8 11", commands)?.report_key, "customer_group_sales");
  assert.equal(resolveReportCommand(manager, "8 شهر 11", commands)?.report_key, "customer_group_sales");
  assert.equal(resolveReportCommand(manager, "8-2026", commands)?.report_key, "customer_group_sales");
  assert.equal(resolveReportCommand(manager, "9 شهر 11", commands)?.report_key, "customer_group_profit");
  assert.equal(canRunCommand(manager, resolveReportCommand(manager, "8 انباك 2026", commands)), false);
  assert.equal(canRunCommand(manager, resolveReportCommand(manager, "8 انباك شهر 11", commands)), false);
  assert.equal(resolveReportCommand(owner, "8 2026", commands), null);
  assert.equal(needsBranchSelection(owner, "8 2026"), true);
  assert.equal(needsBranchSelection(owner, "8-2026"), true);
  assert.equal(needsBranchSelection(owner, "9 شهر 11"), true);
  assert.equal(resolveReportCommand(owner, "8 السبعة 2026", commands)?.branch_id, "sabaa");
  assert.equal(resolveReportCommand(owner, "8 السبعة شهر 11", commands)?.branch_id, "sabaa");
  assert.equal(canRunCommand(owner, resolveReportCommand(owner, "9 السبعة 2026", commands)), true);
  assert.equal(isNumericReportCommand("9 السبعة 2026"), true);
  assert.equal(isNumericReportCommand("9-2026"), true);
  assert.match(helpMenu(manager, commands), /8 2026/);
  assert.doesNotMatch(helpMenu(manager, commands), /انباك/);
  assert.deepEqual(customerGroupPeriod("2026-12-20", null), { from: "2026-12-01", to: "2026-12-20" });
  assert.deepEqual(customerGroupPeriod("2026-12-20", 2026), { from: "2026-01-01", to: "2026-12-20" });
  assert.deepEqual(customerGroupPeriod("2026-12-20", 2025), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(customerGroupPeriod("2026-12-20", null, 11), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(customerGroupPeriod("2026-12-20", null, 12), { from: "2026-12-01", to: "2026-12-20" });
  assert.deepEqual(customerGroupPeriod("2026-12-20", 2024, 2), { from: "2024-02-01", to: "2024-02-29" });
  assert.throws(() => customerGroupPeriod("2026-02-10", null, 11));
  assert.throws(() => customerGroupPeriod("2026-12-20", null, 13));
  assert.throws(() => customerGroupPeriod("2026-12-20", 2027));
});
test("customer-group rankings exclude tree rollups and separate profit currencies", () => {
  const sales = customerGroupSalesRanking([
    { indent: 0, entity: "جميع مجموعات العملاء", total: 150 },
    { indent: 1, entity: "رئيسية", total: 100 },
    { indent: 2, entity: "فرعية", total: 70 },
    { indent: 1, entity: "مستقلة", total: 50 },
  ]);
  assert.deepEqual(sales, [{ name: "فرعية", amount: 70 }, { name: "مستقلة", amount: 50 },
    { name: "رئيسية", amount: 30 }]);
  assert.equal(sales.reduce((sum, row) => sum + row.amount, 0), 150);
  const profit = customerGroupProfitRanking([
    { customer_group: "أ", gross_profit: 20, selling_amount: 50, currency: "LYD" },
    { customer_group: "ب", gross_profit: 70, selling_amount: 100, currency: "LYD" },
    { customer_group: "ج", gross_profit: 100, selling_amount: 200, currency: "USD" },
    { customer_group: "Total", gross_profit: 190, selling_amount: 350, currency: null },
  ]);
  assert.deepEqual(profit.map(row => row.name), ["ب", "أ", "ج"]);
  assert.throws(() => customerGroupSalesRanking([{ indent: 0, entity: "الجميع", total: 2 },
    { indent: 1, entity: "أ", total: null }]));
});
test("sales periods compare matching days and reject invalid totals", () => {
  assert.equal(shiftMonthClamped("2026-08-31", -6), "2026-02-28");
  assert.deepEqual(previousMonthToDate("2026-03-31"), { from: "2026-02-01", to: "2026-02-28" });
  assert.equal(salesTotal([{ indent: 0, entity: "صنف", total: 12 },
    { indent: 1, entity: "فرعي", total: 5 }, { indent: 0, entity: "ثان", total: -2 }]), 10);
  assert.throws(() => salesTotal([{ indent: 0, entity: "صنف", total: null }]));
  assert.equal(stockValue({ bal_val: 123, stock_value: 999 }), 123);
  assert.equal(stockValue({ stock_value: "50" }), 50);
});
test("dormant stock excludes recent, sold and uncertain items and sorts within units", () => {
  const base = { unit: "قطعة", netSold: 0, availableSince: "2026-06-01", lastSale: null, issues: [] };
  const items = [
    { ...base, code: "A", name: "أ", qty: 5 }, { ...base, code: "B", name: "ب", qty: 12 },
    { ...base, code: "C", name: "ج", qty: 30, availableSince: "2026-10-01" },
    { ...base, code: "D", name: "د", qty: 50, netSold: 2 },
    { ...base, code: "E", name: "هـ", qty: 40, issues: ["رصيد غير مؤكد"] },
    { ...base, code: "F", name: "و", qty: 3, unit: "متر" },
  ];
  const groups = dormantItemsByUnit(items, "2026-06-20");
  assert.deepEqual(groups.get("قطعة")?.map(item => item.code), ["B", "A"]);
  assert.deepEqual(groups.get("متر")?.map(item => item.code), ["F"]);
});
test("only the granted branch command works", () => {
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), true);
  assert.equal(normalizePhone("218912345678"), "+218912345678");
  assert.equal(normalizePhone("0912345678"), "");
  assert.equal(normalizeCommand("  تَقرير   مدير فرع السبعة "), command.phrase);
});
test("help lists only permitted reports and prefers the shorter alias", () => {
  const user = { enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase, "تقرير السبعة"] };
  const commands = [
    { ...command, report_key: "branch_manager" },
    { phrase: "تقرير السبعة", branch_id: "sabaa", report_key: "branch_manager", enabled: true },
    { phrase: "تقرير انباك", branch_id: "enbaak", report_key: "branch_manager", enabled: true },
  ];
  assert.equal(isHelpCommand(" مُسَاعَدَة "), true);
  assert.deepEqual(allowedReportCommands(user, commands), ["تقرير السبعة"]);
  assert.deepEqual(allowedReportCommands(null, commands), []);
});
