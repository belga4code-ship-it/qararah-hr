import test from "node:test";
import assert from "node:assert/strict";
import { stockSearch } from "../src/lib/stock-search.ts";

const rows = [
  { item_code: "QA-12", item_name: "رُخام أبيض", warehouse: "شرق", bal_qty: 12.75, stock_uom: "م2" },
  { item_code: "QA-12", item_name: "رُخام أبيض", warehouse: "غرب", bal_qty: 0, stock_uom: "م2" },
  { item_code: "MB-4", item_name: "حلية رمادية", warehouse: "غرب", bal_qty: -3, stock_uom: "م" },
  { item_code: "ABC-40", item_name: null, warehouse: "غرب", bal_qty: 4, stock_uom: "قطعة" },
];

test("search by partial Arabic name, multiple terms or item code retains every warehouse and quantity", () => {
  for (const query of ["  ابيض رخـام ", "رخا", "QA-١٢", "qa-12", "أبيض 12"]) {
    assert.deepEqual(rows.filter(stockSearch(query, "")), rows.slice(0, 2));
  }
  assert.deepEqual(rows.filter(stockSearch("حليه", "غرب")), [rows[2]]);
  assert.deepEqual(rows.filter(stockSearch("abc", "")), [rows[3]]);
});

test("local warehouse selection intersects with text and can be cleared", () => {
  assert.deepEqual(rows.filter(stockSearch("ابيض", "غرب")), [rows[1]]);
  assert.deepEqual(rows.filter(stockSearch("رمادية", "شرق")), []);
  assert.deepEqual(rows.filter(stockSearch(" ", "غرب")), rows.slice(1));
  assert.deepEqual(rows.filter(stockSearch("", "")), rows);
});
