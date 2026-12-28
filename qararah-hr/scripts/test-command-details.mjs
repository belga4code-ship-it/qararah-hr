import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as sales from "../src/lib/sales-command.ts";
import * as debt from "../src/lib/command-debt.ts";
import * as reps from "../src/lib/rep-performance.ts";
import * as detail from "../src/lib/command-details.ts";

function load(path, mocks) {
  const source = readFileSync(path, "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, (k) => {
    if (!Object.hasOwn(mocks, k)) throw Error(k);
    return mocks[k];
  });
  return mod.exports;
}
const date = "2026-12-26",
  company = "Test",
  currency = "LYD";
const config = {
  id: "gr",
  name: "GR",
  company,
  url: "https://example.invalid",
  key: "fixture",
  secret: "fixture",
};
const base = {
  name: "A",
  customer: "C",
  customer_name: "Customer",
  customer_group: "General",
  posting_date: date,
  base_net_total: 100,
  base_grand_total: 110,
  is_return: 0,
};
const returns = { ...base, name: "R", return_against: "A", is_return: 1, base_net_total: -20 };
const group = "عبدالله ابوزقية GR";
function setup({ authorized = true, wrongCompany = false, outsidePeriod = false, repeat = false } = {}) {
  const calls = [];
  const stockRequest = async (config, path, q) => {
    calls.push(path);
    if (path.endsWith("/A"))
      return {
        data: {
          ...base,
          posting_date: outsidePeriod ? date : "2026-01-15",
          company: wrongCompany ? "Other" : company,
          docstatus: 1,
          items: [{ item_code: "X", qty: 2, base_net_rate: 50, base_net_amount: 100 }],
        },
      };
    const fields = JSON.parse(q.fields),
      filters = JSON.parse(q.filters);
    if (path.endsWith("Customer"))
      return { data: Number(q.limit_start) ? [] : [{ name: "C", customer_group: group }] };
    assert.deepEqual(filters.slice(0, 2), [
      ["company", "=", company],
      ["docstatus", "=", 1],
    ]);
    const slice = (rows) => ({
      data: rows.slice(repeat ? 0 : Number(q.limit_start), (repeat ? 0 : Number(q.limit_start)) + 1),
    });
    if (path.endsWith("Payment%20Entry")) {
      assert.ok(filters.some((f) => f[0] === "payment_type" && f[2] === "Receive"));
      return slice([
        {
          name: "P",
          party: "C",
          party_name: "Customer",
          mode_of_payment: "Cash",
          posting_date: date,
          base_received_amount: 70,
          paid_amount: 70,
          paid_from_account_currency: "LYD",
        },
      ]);
    }
    if (fields.includes("sales_team.idx"))
      return slice([
        { name: "A", idx: 1, sales_person: "One", allocated_percentage: 60 },
        { name: "A", idx: 2, sales_person: "Two", allocated_percentage: 40 },
        { name: "R", idx: null, sales_person: null, allocated_percentage: null },
      ]);
    if (fields.includes("items.idx"))
      return slice(
        [base, returns].map((r) => ({ name: r.name, idx: 1, item_code: "X", base_net_amount: r.base_net_total })),
      );
    if (filters.some((f) => f[0] === "is_return")) return slice([base]);
    return slice([base, returns]);
  };
  const api = load("src/lib/erp-command-details.ts", {
    "server-only": {},
    "./erpnext-stock": { stockRequest },
    "./sales-command": sales,
    "./command-debt": debt,
    "./rep-performance": reps,
    "./command-details": detail,
    "./erp-financial": {
      financialReport: async () => ({
        summary: [{ label: "Net Loss", value: 5, currency }],
        result: { result: [{ account_name: "Salaries", total: 20 }] },
      }),
    },
    "./erpnext-debts": {
      fetchDebts: async (branch, asOf) => {
        assert.equal(asOf, date);
        return {
          customerCredits: [],
          rows: [
            ["C", group],
            ["زبون", "General"],
            ["X", debt.specialGroups[0]],
            ["Y", debt.specialGroups[1]],
          ].map(([customerCode, group]) => ({ currency, name: "Client", customerCode, group, balance: 55 })),
        };
      },
    },
  });
  const { GET } = load("src/app/api/qararah365/command/details/route.ts", {
    "@/lib/qararah-report-access": { qararahReportReader: async () => authorized },
    "@/lib/erpnext-sales": {
      branchConnections: async () => [config],
      fetchBranchCompanyCurrency: async () => currency,
      validateSalesFilters() {},
    },
    "@/lib/qararah-exchange": { tripoliDate: () => date },
    "@/lib/command-details": detail,
    "@/lib/erp-command-details": api,
  });
  const request = (kind) =>
    GET(new Request("https://example.invalid/?branch=gr&from=2026-01-01&to=2026-01-31&kind=" + kind));
  return {
    calls,
    request,
    read: async (kind) => {
      const res = await request(kind);
      assert.equal(res.status, 200);
      return res.json();
    },
  };
}
test("Rejects anonymous access, unknown reports and out-of-scope invoices", async () => {
  const unauth = setup({ authorized: false });
  assert.equal((await unauth.request("sales")).status, 403);
  assert.equal(unauth.calls.length, 0);
  for (const k of ["invalid", "sales&invoice=A", "sales&view=bad"])
    assert.equal((await setup().request(k)).status, 400);
  assert.equal((await setup({ wrongCompany: true }).request("invoices&invoice=A")).status, 502);
  assert.equal((await setup({ outsidePeriod: true }).request("invoices&invoice=A")).status, 502);
  assert.equal((await setup().read("invoices&invoice=A")).rows[0].value, 100);
});
test("All sales views reconcile returns and shared invoices exactly once", async () => {
  for (const view of Object.keys(detail.views)) {
    const data = await setup().read("sales&view=" + view);
    assert.equal(data.total, 80);
    assert.deepEqual(data.warnings, []);
    if (view === "reps")
      assert.deepEqual(
        data.rows.map((r) => r.value),
        [48, 32],
      );
  }
  assert.equal((await setup({ repeat: true }).request("sales")).status, 502);
});
test("Debt uses current balances, removes all three exclusions and reads latest receipt and purchase", async () => {
  const data = await setup().read("debts");
  assert.equal(data.total, 55);
  assert.equal(data.rows.length, 1);
  assert.deepEqual(data.rows[0].cells.slice(4), [date, 70, 0, date, 110]);
  assert.ok(detail.inAge(60, "60") && !detail.inAge(60, "30") && detail.inAge(90, "90"));
  assert.ok(detail.inAge(null, "none") && !detail.inAge(undefined, "none"));
});
test("Profit uses the signed summary, receipts use base amounts and invoice counts exclude returns", async () => {
  const { read } = setup();
  const p = await read("profit");
  assert.equal(p.total, -5);
  assert.deepEqual(p.rows[0].cells, ["Salaries", 20]);
  const receipts = await read("payments");
  assert.equal(receipts.total, 70);
  assert.equal(receipts.rows[0].rep, group);
  const invoices = await read("invoices");
  assert.equal(invoices.total, 1);
  assert.equal(invoices.rows[0].invoice, "A");
});
