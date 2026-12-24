import assert from "node:assert/strict";
import { test } from "node:test";
import { inventoryComparison, inventoryTransfers } from "../src/lib/inventory-comparison.ts";

const item = (branchId, qty, netSold, status = "active", overrides = {}) => ({
  branchId, branch: branchId, code: "A", name: "رخام", unit: "قطعة", qty, netSold, status,
  issues: [], unitCost: 10, ...overrides,
});
const report = (items, partial = false) => ({
  options: { from: "2026-06-19", to: "2026-12-19", targetCoverageMonths: 2 },
  summary: { partial },
  sources: [...new Set(items.map(row => row.branchId))].map(branchId => ({ branchId, source: { asOf: "2026-12-19" } })),
  items,
});

test("transfer allocation never spends one sender's stock twice", () => {
  const data = report([item("sender", 5, 0, "stagnant"), item("a", 0, 18), item("b", 0, 18)]);
  const rows = inventoryTransfers(data);
  assert.ok(rows.length > 0);
  assert.equal(rows.reduce((sum, row) => sum + row.qty, 0), 5);
  assert.equal(rows.reduce((sum, row) => sum + row.value, 0), 50);
});

test("transfer allocation never fills the same receiver shortage twice", () => {
  const data = report([item("one", 20, 0, "severe"), item("two", 20, 0, "stagnant"), item("receiver", 1, 6)]);
  const rows = inventoryTransfers(data);
  const months = (Date.parse(data.options.to) - Date.parse(data.options.from)) / (30.44 * 86400000);
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.qty, 0) - (6 / months * 2 - 1)) < 1e-9);
});

test("partial, date-mismatched, mismatched unit, or mismatched name are excluded", () => {
  const a = item("a", 10, 0, "stagnant");
  const b = item("b", 0, 12);
  assert.deepEqual(inventoryTransfers(report([a, b], true)), []);
  const old = report([a, b]); old.sources[0].source.asOf = "2026-11-30";
  assert.deepEqual(inventoryTransfers(old), []);
  assert.deepEqual(inventoryTransfers(report([a, { ...b, unit: "متر" }])), []);
  assert.deepEqual(inventoryTransfers(report([a, { ...b, name: "مختلف" }])), []);
  assert.deepEqual(inventoryTransfers(report([{ ...a, status: "slow" }, b])), []);
});

test("comparison retains items present in only one branch without inventing a zero", () => {
  const rows = inventoryComparison(report([item("a", 2, 1), item("b", 3, 1, "active", { code: "B" })]));
  assert.deepEqual(rows.map(row => row.code), ["A", "B"]);
  assert.equal(rows[0].branches.has("b"), false);
});
