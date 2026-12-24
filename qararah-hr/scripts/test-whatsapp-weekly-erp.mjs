import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as analysis from "../src/lib/customer-group-collections.ts";
import * as detail from "../src/lib/customer-group-detail.ts";
import * as metrics from "../src/lib/whatsapp-report-metrics.ts";

test("weekly ERP query preserves exact range through month and year boundary", async () => {
  const requests = [];
  const mocks = { "server-only": {}, "./customer-group-collections": analysis, "./customer-group-detail": detail,
    "./whatsapp-report-metrics": metrics, "./qararah-exchange": { tripoliDate: () => "2027-01-02" },
    "./erpnext-sales": { branchConnections: async () => [{ id: "sabaa", name: "السبعة", company: "Company", key: "test", secret: "test", url: "https://erp.invalid" }] } };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/erpnext-group-collections.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} }; new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    const u = new URL(url); requests.push(u);
    if (u.pathname.endsWith("/Customer")) return { ok: true, json: async () => ({ data: [{ name: "A", customer_group: "G" }] }) };
    if (u.pathname.endsWith("/Payment%20Entry")) return { ok: true, json: async () => ({ data: [] }) };
    const dates = JSON.parse(u.searchParams.get("filters"));
    const row = { party: "A", account_currency: "LYD", opening_balance: 0, closing_balance: 10,
      invoiced_amount: dates.from_date === "2026-12-26" ? 4 : 6, paid_amount: 0, return_amount: 0 };
    return { ok: true, json: async () => ({ message: { result: [row] } }) };
  };
  try {
    const report = await module.exports.fetchCustomerGroupCollections("sabaa", 2026, null, { from: "2026-12-26", asOf: "2027-01-01" });
    const ranges = requests.filter(u => u.pathname.includes("query_report")).map(u => JSON.parse(u.searchParams.get("filters"))).map(x => [x.from_date, x.to_date]);
    assert.deepEqual(ranges, [["2026-12-26", "2026-12-31"], ["2027-01-01", "2027-01-01"]]);
    assert.equal(report.rows[0].totalInvoiced, 10);
    const receiptFilters = JSON.parse(requests.find(u => u.pathname.endsWith("/Payment%20Entry")).searchParams.get("filters"));
    assert(receiptFilters.some(x => x[0] === "posting_date" && x[2] === "2026-12-26"));
  } finally { globalThis.fetch = oldFetch; }
});
