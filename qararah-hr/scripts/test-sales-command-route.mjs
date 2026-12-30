import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as debt from "../src/lib/command-debt.ts";
import * as sales from "../src/lib/sales-command.ts";

const code = ts.transpileModule(readFileSync("src/app/api/qararah365/command/route.ts", "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function setup({ failReceipt = false } = {}) {
  const calls = [];
  const mocks = {
    "@/lib/qararah-report-access": { qararahReportReader: async () => ({ supabase: { from: () => ({
      select() { return this; }, contains() { return this; }, eq() { return this; }, lte() { return this; },
      order() { return this; }, limit() { return this; }, async maybeSingle() { return { data: null }; },
    }) } }) },
    "@/lib/erpnext-sales": { branchConnections: async () => [{ id: "sabaa", company: "branch", key: "key", secret: "secret", url: "https://example.invalid" }],
      fetchBranchCompanyCurrency: async () => "LYD", validateSalesFilters() {} },
    "@/lib/whatsapp-center-sales": { commandItems: async () => [], commandSales: async () => ({ bills: null, payments: null }) },
    "@/lib/erp-financial": { financialReport: async () => ({ summary: [] }) },
    "@/lib/command-debt": debt,
    "@/lib/erpnext-debts": { fetchDebts: async (...args) => { calls.push({ source: "debts", args }); return { customerCredits: [], rows: [
      { customerCode: "A", group: "عادية", name: "A", currency: "LYD", balance: 100, lastPayment: null, lastAmount: 0 },
      ...Array.from({length:11}, (_,i)=>({customerCode:String(i),name:"سلفة",balance:500,currency:"LYD",group:debt.specialGroups[0]})),
      { customerCode: "B", name: "B", currency: "USD", balance: 50 },
    ] }; } },
    "@/lib/qararah-exchange": { tripoliDate: () => "2026-12-26" },
    "@/lib/sales-command": sales,
    "@/lib/erpnext-stock": { stockRequest: async (_config, path, params) => {
      const filters = JSON.parse(params.filters); calls.push({ source: path, filters });
      if (path.includes("Payment")) {
        if (failReceipt) throw Error("unavailable");
        return { data: [{ posting_date: "2023-07-13", paid_amount: 39000, paid_from_account_currency: "LYD" }] };
      }
      return { data: [{ posting_date: "2026-12-01", base_grand_total: 125 }] };
    } },
  };
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, key => mocks[key]);
  return { get: async (from, to, fields = "") => {
    const response = await mod.exports.GET(new Request(`https://example.invalid/api?part=analysis&branch=sabaa&from=${from}&to=${to}&fields=${fields}`));
    assert.equal(response.status, 200); return response.json();
  }, calls };
}

test("current debt and receipt ignore selected sales period and customer group", async () => {
  const run = setup();
  const a = await run.get("2026-01-01", "2026-01-31");
  const b = await run.get("2026-12-01", "2026-12-26");
  assert.deepEqual(a.debts, b.debts);
  assert.equal(a.debts.total, 100);
  assert.equal(a.debts.breakdown.advances.length,11);
  assert.equal(a.debts.customers.length,1);
  assert.equal(a.debts.otherCurrencies, true);
  assert.equal(a.debts.customers[0].lastPayment, "2023-07-13");
  assert.equal(a.debts.customers[0].lastAmount, 39000);
  assert.equal(a.debts.customers[0].daysSincePayment, 1262);
  assert.deepEqual(a.debts.customers[0].purchase, { date: "2026-12-01", amount: 125 });
  for (const call of run.calls.filter(call => call.source === "debts"))
    assert.deepEqual(call.args, ["sabaa", "2026-12-26", { balancesOnly: true, skipAging: true, classificationGroups: debt.specialGroups }]);
  for (const call of run.calls.filter(call => Array.isArray(call.filters))) {
    assert.equal(call.filters.some(filter => ["customer_group", "due_date"].includes(filter[0])), false);
    assert.equal(call.filters.some(filter => filter[0] === "posting_date" && filter[2] === "2026-12-26"), true);
  }
});

test("receipt read failures remain unavailable and are flagged", async () => {
  const result = await setup({ failReceipt: true }).get("2026-12-01", "2026-12-26");
  assert.equal(result.debts.paymentFailed, true);
  assert.equal(result.debts.customers[0].lastPayment, null);
  assert.equal(result.debts.customers[0].lastAmount, null);
  assert.deepEqual(result.debts.customers[0].purchase, { date: "2026-12-01", amount: 125 });
});

test("Branch-specific exclusions keep shared holding accounts and pending customers in customer debt", () => {
  assert.equal(debt.category("gr", "زبون", "مديونية مصانع الشركة"), "internal");
  assert.equal(debt.category("holding", "زبون", "مديونية مصانع الشركة"), "customers");
  assert.equal(debt.category("sabaa", "قرارة السبعهSK", "رمزي الغزال"), "customers");
  assert.equal(debt.category("ain_zara", "فاتورة مبدئية", "مديونية فروع شركة قرارة"), "customers");
  assert.equal(debt.category("gr", "B", "مصانع الشركة G . R"), "customers");
  assert.equal(debt.category("holding", "new", "مديونية شركة قرارة القديمة"), "legacy");
  const { breakdown, customers } = debt.splitDebts("gr", [
    {customerCode:"C",name:"C",balance:10,group:"مديونية مصانع الشركة"},
    {customerCode:"D",name:"D",balance:20,group:"مجموعة سلف الشركات الفرعية"},
  ], [{id:"زبون|LYD",name:"A",balance:5,currency:"LYD",group:"مديونية مصانع الشركة"}]);
  assert.deepEqual(customers.map(r=>r.balance),[10]);
  assert.deepEqual(breakdown.internal,[{name:"A",debit:0,credit:5}]);
  assert.equal(breakdown.advances[0].debit,20);
});

test("Inventory retry skips debtor and payment lookups", async () => {
  const run = setup();
  const result = await run.get("2026-12-01", "2026-12-26", "stock");
  assert.equal(result.debts, null);
  assert.equal(result.items, null);
  assert.deepEqual(run.calls, []);
});

test("Only the approved Sabaa staff account moves from customer debt to internal balances", () => {
  const code = "موظفين الشركة";
  const staff = { customerCode: code, name: code, group: "General", balance: 150 };
  const other = { ...staff, customerCode: "another-code", balance: 25 };
  const { customers, breakdown } = debt.splitDebts("sabaa", [staff, other], []);
  assert.deepEqual(customers, [other]);
  assert.deepEqual(breakdown.internal, [{ name: code, debit: 150, credit: 0 }]);
  assert.deepEqual(debt.splitDebts("gr", [staff], []).customers, [staff]);
  const credit = { ...staff, id: code + "|LYD", currency: "LYD" };
  assert.deepEqual(debt.splitDebts("sabaa", [], [credit]).breakdown.internal, [
    { name: code, debit: 0, credit: 150 },
  ]);
});

test("Each cutting factory excludes only its approved counterparty from customer debt", () => {
  const gr = { customerCode: "شركة قرارة الرئيسي مصراتة GR", group: "مديونية مصانع الشركة", name: "GR", balance: 200 };
  const fk = { customerCode: "مجموعة شركة قرارة FK القابضة", group: "مجموعة عملاء القص والجلي", name: "FK", balance: 100 };
  for (const [branch, internal, external] of [
    ["misrata_cut", gr, fk],
    ["misrata_cut_new", fk, gr],
  ]) {
    const other = { ...internal, customerCode: "different-code", balance: 50 };
    const report = debt.splitDebts(branch, [gr, fk, other], []);
    assert.deepEqual(report.customers, [external, other]);
    assert.deepEqual(report.breakdown.internal, [{ name: internal.name, debit: internal.balance, credit: 0 }]);
    const credit = { ...internal, id: internal.customerCode + "|LYD", currency: "LYD" };
    assert.deepEqual(debt.splitDebts(branch, [], [credit]).breakdown.internal, [
      { name: internal.name, debit: 0, credit: internal.balance },
    ]);
  }
});
