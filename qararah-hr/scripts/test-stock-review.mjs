import test from "node:test";
import assert from "node:assert/strict";
import { combineBalances, compareStock, priceKey, reviewBalance } from "../src/lib/stock-review.ts";

test("the same item and warehouse in two branches keep independent sales and values", () => {
  const parts = ["a","b"].map(id => ({ id, data: { branch: id, fetchedAt: "2026-05-01",
    columns: [{ fieldname: "item_code" }], rows: [{ warehouse: "main", item_code: "12", bal_val: 15, bal_qty: 3 }] } }));
  const result = combineBalances(parts);
  assert.deepEqual(result.columns.map(c => c.fieldname), ["_branch", "item_code"]);
  const prices = new Map([[priceKey("a","12"), { sale: { date: "2025-12-31" } }],
    [priceKey("b","12"), { sale: { date: "2026-01-01" } }]]);
  const review = reviewBalance(result.rows, "2026-05-01", r => prices.get(priceKey(r._branchId, r.item_code)));
  assert.deepEqual(review.stale.map(r => r._branch), ["a"]);
  assert.equal(review.value, 15);
});

test("only positive stock with verified older sales counts, even after stock transfers", () => {
  const old = { date: "2024-05-12" };
  const rows = [null, "error", undefined, old, old, old, old].map((sale, i) => ({
    sale, in_qty: 8, bal_qty: [1,1,1,0,-1,2,3][i], bal_val: i === 6 ? null : "18.25",
  }));
  const review = reviewBalance(rows, "2026-05-01", r => ({ sale: r.sale }));
  assert.deepEqual(review.never, [rows[0]]);
  assert.deepEqual(review.stale, rows.slice(5));
  assert.deepEqual([review.pending, review.failed, review.missingValue, review.value], [1,1,1,18.25]);
});

test("branch comparisons combine warehouses, sort quantities and separate codes and units", () => {
  const base = { item_code: "01", stock_uom: "m2", _branchId: "a", bal_qty: "2.5", bal_val: "2100" };
  const items = compareStock([base, { ...base, _branchId: "b", bal_qty: 7 },
    { ...base, warehouse: "second" }, { ...base, item_code: "02" }, { ...base, stock_uom: "m" }],
    row => row.stock_uom);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].balances.map(b => [b.id, b.quantity]), [["b", 7], ["a", 5]]);
  assert.deepEqual([items[0].quantity, items[0].value], [12, 6300]);
  assert.equal(items[0].balances[1].entries.length, 2);
});

test("missing balances don't turn into zero or a misleading total", () => {
  const [item] = compareStock([{ item_code: "A", bal_qty: 10, bal_val: 0 },
    { item_code: "A", bal_qty: null, bal_val: "" }], () => "m");
  assert.equal(item.quantity, null);
  assert.equal(item.value, null);
});
