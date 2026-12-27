import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as metrics from "../src/lib/whatsapp-report-metrics.ts";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as dates from "../src/lib/sales-command.ts";
import { monthRange } from "../src/lib/rep-performance.ts";

const source = readFileSync(new URL("../src/lib/whatsapp-owner-finance.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(overrides = {}) {
  const calls = [];
  const api = {
    branchConnections: () => policy.reportBranches,
    fetchBranchCompanyCurrency: () => "LYD",
    ...overrides,
  };
  const mock = new Proxy({}, { get: (_, key) => async (...args) => {
    calls.push([key, ...args]);
    assert.ok(api[key], String(key));
    return api[key](...args);
  } });
  const real = { "./whatsapp-report-metrics": metrics, "./whatsapp-report-policy": policy,
    "./sales-command": dates, "./rep-performance": { monthRange }, ...overrides.modules };
  const out = {};
  new Function("require", "exports", code)(key => real[key] ?? mock, out);
  return { run: out.ownerFinance, calls };
}

const today = "2024-03-06";
const profit = (gross_profit, selling_amount = 100, currency = "LYD", customer_group = "A") =>
  ({ gross_profit, selling_amount, currency, customer_group });
const debt = (balance, currency = "LYD") => ({ balance, currency, overdue: 21,
  aging: [{ days: 90, amount: 10 }, { days: 91, amount: 11 }] });

test("only exact own keys and known IDs are accepted, with no implicit holding expansion", async () => {
  const { run, calls } = fixture();
  const access = Object.assign(Object.create({ receivables: ["gr"] }),
    { profit: ["gr"], stock: ["*"], sales_center: ["unknown"], reps_center: [] });
  assert.equal(await run(access, "alerts", today), "");
  assert.equal(await run({ stock: ["holding"] }, "alerts", "2024-02-30"), "");
  await run({ branch_manager: ["gr"], stock: ["holding"] }, "profit", today);
  assert.deepEqual(calls, []);
});

test("finance scopes each call to its own branches, counts positive balances and separates currencies", async () => {
  const { run, calls } = fixture({
    fetchDebts: () => ({ agingAvailable: true, rows: [debt(110), debt(42, "USD")] }),
    fetchPayables: () => ({ rows: [debt(-9), debt(67)] }),
    fetchStock: () => ({ rows: [{ bal_qty: 2, bal_val: 36 }, { bal_qty: -1, bal_val: -6 }] }),
    fetchProfitReport: () => ({ rows: [profit(9)] }),
    commandSales: () => ({ payments: 15 }),
  });
  const text = await run({ branch_manager: ["gr"], receivables: ["holding", "gr"], stock: ["sabaa", "sabaa"],
    customer_group_profit: ["enbaak"], sales_center: ["tameer"] }, "finance", today);
  for (const part of ["110 LYD", "42 USD", "21 USD", "67 LYD", "36 LYD", "9 LYD", "15 LYD"])
    assert.ok(text.includes(part), text);
  assert.deepEqual(calls.map(([key, id]) => [key, id?.id ?? id]).sort(), [
    ["fetchDebts", "gr"], ["fetchDebts", "holding"], ["fetchPayables", "gr"], ["fetchStock", "sabaa"],
    ["fetchProfitReport", "enbaak"], ["branchConnections", undefined], ["commandSales", "tameer"],
    ["fetchBranchCompanyCurrency", "sabaa"], ["fetchBranchCompanyCurrency", "tameer"],
  ].sort());
});

test("weighted gross margin, total excluded, prior unavailable per currency and leap month comparison", async () => {
  const { run, calls } = fixture({ fetchProfitReport: (_, from) => ({ rows: from === "2024-02-01"
    ? [profit(10), profit(60, 300, "LYD", "B"), profit(3, 0, "USD"), profit(73, 400, "LYD", "Total")]
    : [profit(50)] }) });
  const cards = [];
  const text = await run({ customer_group_profit: ["gr"] }, "profit", "2024-02-29", (...row)=>cards.push(row));
  assert.deepEqual(cards,[["gr","LYD",70,17.5,20],["gr","USD",3,null,null]]);
  assert.match(text, /70 LYD .*17.5%/);
  assert.match(text, /50 LYD .*50% .*20 LYD/);
  assert.match(text, /3 USD .*غير متاح/);
  assert.deepEqual(calls.map(c => c.slice(2, 4)), [["2024-02-01", "2024-02-29"], ["2024-01-01", "2024-01-31"]]);
});

test("only confirmed alerts survive partial failure, with strict ageing and complete weeks", async () => {
  const totals = [100, 90, 80];
  const { run, calls } = fixture({
    fetchSalesReport: () => ({ rows: [{ entity: "a", total: totals.shift() }] }),
    fetchDebts: () => ({ rows: [debt(120)], agingAvailable: true }),
    fetchProfitReport: () => { throw Error("offline"); },
    repReport: () => ({ verified: true, priorAvailable: true, reps: [{ growth: null }, { growth: -20 }] }),
  });
  const text = await run({ sales_center: ["gr"], receivables: ["holding"], customer_group_profit: ["sabaa"],
    reps_center: ["gr"] }, "alerts", today);
  assert.match(text, /11 LYD/);
  assert.match(text, /100، 90، 80/);
  assert.match(text, /حتى 2024-02-29/);
  assert.match(text, /1 من المندوبين/);
  assert.doesNotMatch(text, /21 LYD|غير متاح|offline|السبعة/);
  assert.deepEqual(calls.filter(c => c[0] === "fetchSalesReport").map(([, r]) => [r.from, r.to]),
    [["2024-02-10", "2024-02-15"], ["2024-02-17", "2024-02-22"], ["2024-02-24", "2024-02-29"]]);
});

test("missing sources and unconfirmed signals cannot generate scheduled messages or zero substitutes", async () => {
  const { run } = fixture({
    fetchProfitReport: () => ({ rows: [profit("")] }),
    fetchStock: () => ({ rows: [{ bal_qty: 2, bal_val: null }] }),
    fetchDebts: () => ({ rows: [debt(101)], agingAvailable: false }),
    fetchSalesReport: () => ({ rows: [] }),
    repReport: () => ({ verified: true, priorAvailable: false, reps: [{ growth: -60 }] }),
    fetchInventoryBranch: () => ({ ledger: [], sales: [], source: { asOf: "2024-03-05" } }),
    fetchCustomerGroupCollections: () => ({ asOf: today, receiptsAvailable: false, rows: [] }),
  });
  const access = Object.fromEntries(["sales_center", "reps_center", "stock", "stagnant_stock", "receivables",
    "customer_group_profit", "customer_group_collections"].map(k => [k, ["gr"]]));
  assert.equal(await run(access, "alerts", today), "");
  const text = await run(access, "finance", today);
  assert.match(text, /101 LYD .*غير متاح/);
  assert.doesNotMatch(text, /\b0 LYD|NaN/);
  assert.match(await run(access, "attention", today), /غير متاح/);
});

test("same-currency debt pressure, margin decline and confirmed dormant stock", async () => {
  const { run } = fixture({
    fetchProfitReport: (_, from) => ({ rows: [profit(from === "2024-03-01" ? 15 : 20)] }),
    fetchCustomerGroupCollections: () => ({ asOf: today, receiptsAvailable: true, rows: [
      { currency: "USD", openingDebt: 50, closingDebt: 75, totalInvoiced: 60, totalCashReceived: 35 },
      { currency: "LYD", openingDebt: 20, closingDebt: 19, totalInvoiced: 10, totalCashReceived: 11 },
    ] }),
    fetchInventoryBranch: () => ({ ledger: [], sales: [], source: { asOf: today } }),
    modules: { "./inventory-analysis": { analyzeInventory: () => ({ items: [
      { qty: 4, netSold: 0, availableSince: "2023-09-06", lastSale: null, issues: [], unit: "box" },
    ] }) } },
  });
  const text = await run({ customer_group_profit: ["gr"], customer_group_collections: ["gr"],
    stagnant_stock: ["gr"] }, "alerts", today);
  assert.match(text, /20% إلى 15%/);
  assert.match(text, /50 إلى 75.*35.*60 USD/);
  assert.match(text, /1 صنف/);
});

test("sales center compares the opening debt at year boundary and reuses today's balance", async () => {
  const { run, calls } = fixture({
    commandSales: () => ({ payments: 12, bills: { sales: 45 } }),
    fetchDebts: (_, date) => ({ agingAvailable: false, rows: [debt(date === "2023-12-31" ? 60 : 93)] }),
    fetchSalesReport: () => ({ rows: [{ entity: "a", total: 12 }] }),
  });
  const text = await run({ sales_center: ["gr"], receivables: ["gr"] }, "alerts", "2024-01-10");
  assert.match(text, /60 إلى 93/);
  assert.deepEqual(calls.filter(c => c[0] === "fetchDebts").map(c => c[2]), ["2024-01-10", "2023-12-31"]);
});

test("healthy and isolated dips are silent, with bounded concurrency across all branches", async () => {
  let active = 0, peak = 0;
  const { run, calls } = fixture({
    async fetchSalesReport({ from }) {
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return { rows: [{ entity: "a", total: from === "2024-02-17" ? 90 : 100 }] };
    },
    fetchProfitReport: () => ({ rows: [profit(12)] }),
  });
  const ids = policy.reportBranches.map(b => b.id);
  const access = { sales_center: ids, customer_group_profit: ids };
  assert.equal(await run(access, "alerts", today), "");
  assert.equal(calls.length, ids.length * 5);
  assert.ok(peak > 0 && peak <= 3);
});

test("failed prior preserves current gross, with no invented comparison", async () => {
  const { run } = fixture({
    fetchProfitReport: (_, from) => {
      if (from === "2024-02-01") throw Error("offline");
      return { rows: [profit(-10)] };
    },
  });
  const access = { customer_group_profit: ["gr"] };
  const text = await run(access, "profit", today);
  assert.match(text, /-10 LYD .* -10%/);
  assert.match(text, /المقارنة \(LYD\) غير متاح/);
  assert.equal(await run(access, "alerts", today), "");
});
