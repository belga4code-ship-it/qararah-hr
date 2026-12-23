import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as metrics from "../src/lib/whatsapp-report-metrics.ts";
import * as aggregate from "../src/lib/customer-group-collections.ts";
import * as details from "../src/lib/customer-group-detail.ts";

test("selected comparison dates constrain both the ledger and receipt queries", async () => {
  const calls = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input); calls.push(url);
    if (url.pathname.includes("query_report")) return Response.json({ message: { result: [{ party: "A", customer_name: "عميل", account_currency: "LYD",
      opening_balance: 10, invoiced_amount: 20, paid_amount: 5, return_amount: 0, closing_balance: 25 }] } });
    if (url.pathname.endsWith("/Customer")) return Response.json({ data: [{ name: "A", customer_group: "مجموعة" }] });
    return Response.json({ data: [{ name: "P", party: "A", posting_date: "2026-11-10", paid_amount: 5, paid_from_account_currency: "LYD" }] });
  };
  const mocks = { "server-only": {}, "./erpnext-sales": { branchConnections: async () => [{ id: "sabaa", name: "السبعة",
    url: "https://example.com", company: "C", key: "key", secret: "secret" }] }, "./qararah-exchange": { tripoliDate: () => "2026-12-23" },
    "./whatsapp-report-metrics": metrics, "./customer-group-collections": aggregate, "./customer-group-detail": details };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/erpnext-group-collections.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name]);
  try {
    const result = await module.exports.fetchCustomerGroupCollections("sabaa", 2026, 11, { asOf: "2026-11-16", includeCustomers: true });
    assert.equal(result.asOf, "2026-11-16"); assert.equal(result.customerDetails.length, 1);
    const ledger = calls.find(url => url.pathname.includes("query_report"));
    const filters = JSON.parse(ledger.searchParams.get("filters"));
    assert.equal(filters.from_date, "2026-11-01"); assert.equal(filters.to_date, "2026-11-16");
    const receipt = calls.find(url => url.pathname.includes("Payment"));
    const receiptFilters = JSON.parse(receipt.searchParams.get("filters"));
    assert(receiptFilters.some(item => item[0] === "posting_date" && item[1] === ">=" && item[2] === "2026-11-01"));
    assert(receiptFilters.some(item => item[0] === "posting_date" && item[1] === "<=" && item[2] === "2026-11-16"));
    await assert.rejects(module.exports.fetchCustomerGroupCollections("sabaa", 2026, 11, { asOf: "2026-12-01" }), /تاريخ نهاية/);
  } finally { globalThis.fetch = oldFetch; }
});
