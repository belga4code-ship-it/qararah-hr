import test from "node:test";
import assert from "node:assert/strict";
import { combineBalances, priceKey, reviewBalance } from "../src/lib/stock-review.ts";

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
