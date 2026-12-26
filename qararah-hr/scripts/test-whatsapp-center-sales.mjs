import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as sales from "../src/lib/sales-command.ts";

const source = readFileSync(new URL("../src/lib/whatsapp-center-sales.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function report(ids) {
  const mocks = {
    "server-only": {},
    "./sales-command": sales,
    "./erpnext-sales": {
      validateSalesFilters() {},
      branchConnections: async () => ids.map(id => ({
        id, name: id, company: id, key: "mock", secret: "mock", url: "https://erp.invalid",
      })),
      fetchBranchCompanyCurrency: async id => id === "C" ? "USD" : id === "D" ? null : "LYD",
      fetchSalesReport: async () => ({ rows: [{ entity: "item", total: 40 }] }),
    },
    "./erpnext-stock": {
      async stockRequest({ id }, path, params) {
        const filters = JSON.parse(params.filters);
        const day = filters[2][2][0];
        if (path.endsWith("Payment%20Entry")) {
          assert.deepEqual(filters.slice(3), [["payment_type", "=", "Receive"], ["party_type", "=", "Customer"]]);
          if (id === "B") throw Error("offline");
          return { data: +params.limit_start ? [] : [{ name: "R", base_received_amount: "45" }] };
        }
        const prior = day === "2025-12-31";
        if (prior && id === "B") throw Error("unavailable");
        const values = prior ? [40] : id === "B" ? [300] : id === "Z" ? [] : [100, -20];
        // Simulate a server limiting responses to one row, or ignoring offsets.
        const offset = id === "E" ? 0 : +params.limit_start;
        return { data: values.slice(offset, offset + 1).map(value => ({
          name: String(value), customer: "buyer", posting_date: day,
          base_net_total: value, is_return: Number(value < 0),
        })) };
      },
    },
  };
  const exports = {};
  new Function("exports", "require", code)(exports, name => mocks[name]);
  return exports.centerSales(ids, "2026-01-01", "2026-01-01");
}

test("net sales, receipts, returns, deduplication and paired growth", async () => {
  const result = await report(["A", "B", "A"]);
  assert.deepEqual(result.rows, [
    ["B", "LYD", 300, null, null, null, 1, 0, 0, 1],
    ["A", "LYD", 80, 40, "100%", 45, 1, 20, 1, 1],
  ]);
  assert.match(result.summary[0], /380.*100%.*1\/2/);
  assert.deepEqual(result.chart, [{ label: "B", value: 300 }, { label: "A", value: 80 }]);
  assert.deepEqual(result.sections[0].rows[1], ["A", "LYD", "buyer", 80]);
  assert.equal(result.sections[1].rows[0][2], "item");
  assert.doesNotMatch(JSON.stringify(result), /profit|ربح|أرباح/i);
});

test("mixed and unknown currencies never share totals or a chart", async () => {
  for (const id of ["C", "D"]) {
    const result = await report(["A", id]);
    assert.equal(result.chart, undefined);
    assert.doesNotMatch(result.summary.join(" "), /160/);
    assert.match(result.summary[0], /LYD.*80/);
  }
});

test("repeated pages invalidate only affected figures, empty pages count as zero", async () => {
  const result = await report(["E", "Z"]);
  assert.deepEqual(result.chart, [{ label: "Z", value: 0 }]);
  assert.equal(result.rows[1][2], null);
  assert.equal(result.rows[1][5], 45);
  assert.match(result.summary.at(-1), /جزئية.*E/);
});

test("single-branch summary includes leaders and return count", async () => {
  const { summary } = await report(["A"]);
  assert.match(summary.join(" "), /المرتجعات 1 بقيمة 20.*buyer.*80.*item.*40/);
});
