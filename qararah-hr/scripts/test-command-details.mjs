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
const date = "2026-01-31",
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
    if (path.endsWith("query_report.run")) {
      const filters = JSON.parse(q.filters);
      assert.equal(filters.company, company);
      assert.equal(q.report_name, "Garrara Customer Ledger Summary");
      return {
        message: {
          result: [
            {
              party: "C",
              currency,
              opening_balance: 20,
              closing_balance: 55,
              invoiced_amount: 125,
              paid_amount: 75,
              return_amount: 10,
            },
            { party: "C", currency: "USD", opening_balance: 300 },
            { party: "OTHER", currency, closing_balance: 4000 },
          ],
        },
      };
    }
    if (path.endsWith("/A"))
      return {
        data: {
          ...base,
          posting_date: outsidePeriod ? "2026-02-01" : "2026-01-15",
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
      if (filters.some(([field]) => field === "party")) {
        if (filters.at(-1)[2][0] === "2026-01-01")
          return slice([
            {
              name: "pay",
              party: "C",
              paid_from_account_currency: currency,
              posting_date: "2026-01-20",
              paid_amount: 70,
            },
          ]);
        assert.deepEqual(filters.slice(2), [
          ["party_type", "=", "Customer"],
          ["payment_type", "=", "Receive"],
          ["party", "=", "C"],
          ["paid_from_account_currency", "=", "LYD"],
          ["posting_date", "between", ["2025-11-15", "2026-01-31"]],
        ]);
        const row = { party: "C", paid_from_account_currency: "LYD" };
        return slice([
          { ...row, name: "A", posting_date: "2026-01-31", paid_amount: 2000 },
          { ...row, name: "B", posting_date: "2026-01-31", paid_amount: 5000 },
          { ...row, name: "C", posting_date: "2025-11-15", paid_amount: 10000 },
        ]);
      }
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
        assert.equal(asOf, "2026-01-31");
        return {
          customerCredits: [],
          rows: [
            ["C", group],
            ["زبون", "General"],
            ["X", debt.specialGroups[0]],
            ["Y", debt.specialGroups[1]],
          ].map(([customerCode, group]) => ({
            currency,
            name: "Client",
            customerCode,
            group,
            balance: 55,
            yearOpening: 20,
            yearPurchases: 125,
          })),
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
  const request = (kind, from = "2026-01-01") =>
    GET(new Request("https://example.invalid/?branch=gr&from=" + from + "&to=2026-01-31&kind=" + kind));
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
  assert.deepEqual(data.rows[0].cells.slice(-5), [date, 70, 0, date, 110]);
  assert.deepEqual(data.rows[0].cells.slice(0, 7), ["Client", group, 20, 125, 70, 55, "ترتفع"]);
  assert.equal(data.rows[0].debt.code, "C");
  assert.equal(data.rows[0].rep, "عبدالله ابوزقية GR");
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

test("Monthly receipts combine paged entries across years and keep empty months", async () => {
  const { request } = setup();
  const res = await request("payments&customer=C", "2025-11-15");
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(
    data.rows.map((row) => row.cells),
    [
      ["2026-01", 2, 7000],
      ["2025-12", 0, 0],
      ["2025-11", 1, 10000],
    ],
  );
  assert.equal(data.total, 17000);
  assert.equal((await request("payments&customer=")).status, 400);
  assert.equal((await request("sales&customer=C")).status, 400);
});

test("Monthly ledger separates cash from book settlement, returns and adjustments", async () => {
  const data = await setup().read("debts&customer=C");
  assert.deepEqual(data.rows[0].cells, ["2026-01", 20, 125, 70, 75, 10, -5, 55]);
  assert.equal((await setup().request("debts&customer=C", "2025-12-30")).status, 400);
});
test("Debt direction flags repeated purchases only with confirmed zero receipts", () => {
  assert.equal(detail.debtTrend(12, 20, 1, 0), "تنخفض");
  assert.equal(detail.debtTrend(20, 20, 2, null), "ثابتة");
  assert.equal(detail.debtTrend(55, 20, 2, 0), "ترتفع · شراء متكرر دون سداد");
  assert.equal(detail.debtTrend(55, 20, 2, 1), "ترتفع");
});

test("Debt table matches the 13 print columns and rounds display only", () => {
  assert.deepEqual(
    ["الفرع", ...detail.headers("debts", "branches")],
    [
      "الفرع",
      "العميل",
      "المجموعة",
      "دين أول السنة",
      "مشتريات الفترة",
      "المقبوض",
      "دين نهاية الفترة",
      "الاتجاه",
      "تاريخ آخر سند قبض",
      "قيمة آخر سند قبض",
      "أيام دون سداد",
      "تاريخ آخر شراء",
      "قيمة آخر شراء",
    ],
  );
  assert.equal(detail.debtWidths.length, 13);
  assert.equal(
    detail.debtWidths.reduce((s, n) => s + n, 0),
    100,
  );
  assert.deepEqual([7370.894, 156438.236, 1290150.96, -0.001, null, "2026-12-30"].map(detail.debtDisplay), [
    "7,371",
    "156,438",
    "1,290,151",
    "0",
    "—",
    "2026-12-30",
  ]);
});
