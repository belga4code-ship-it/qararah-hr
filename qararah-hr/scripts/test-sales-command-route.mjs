import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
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
    "@/lib/erpnext-debts": { fetchDebts: async (...args) => { calls.push({ source: "debts", args }); return { rows: [
      { customerCode: "A", name: "A", currency: "LYD", balance: 100, lastPayment: null, lastAmount: 0 },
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
  return { get: async (from, to) => {
    const response = await mod.exports.GET(new Request(`https://example.invalid/api?part=analysis&branch=sabaa&from=${from}&to=${to}`));
    assert.equal(response.status, 200); return response.json();
  }, calls };
}

test("current debt and receipt ignore selected sales period and customer group", async () => {
  const run = setup();
  const a = await run.get("2026-01-01", "2026-01-31");
  const b = await run.get("2026-12-01", "2026-12-26");
  assert.deepEqual(a.debts, b.debts);
  assert.equal(a.debts.total, 100);
  assert.equal(a.debts.otherCurrencies, true);
  assert.equal(a.debts.customers[0].lastPayment, "2023-07-13");
  assert.equal(a.debts.customers[0].lastAmount, 39000);
  assert.equal(a.debts.customers[0].daysSincePayment, 1262);
  assert.deepEqual(a.debts.customers[0].purchase, { date: "2026-12-01", amount: 125 });
  for (const call of run.calls.filter(call => call.source === "debts"))
    assert.deepEqual(call.args, ["sabaa", "2026-12-26", { balancesOnly: true, skipAging: true }]);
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
