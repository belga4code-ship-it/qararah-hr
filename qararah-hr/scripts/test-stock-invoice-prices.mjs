import assert from "node:assert/strict";
import test from "node:test";
import { invoicePrices, priceRequest } from "../src/lib/stock-invoice-prices.ts";

const to = "2026-12-31";
const line = { name: "INV-2", currency: "LYD", posting_date: "2026-12-20", item_code: "A", idx: 1, rate: 12.34, uom: "متر مربع" };

test("stock price requests require bounded lists, a valid date, and preserve leading zeroes", () => {
  assert.deepEqual(priceRequest(new URLSearchParams("to=" + to + "&code=001&code=001&code=002")), { to, codes: ["001", "002"] });
  for (const query of ["to=2026-02-30&code=A", "code=A", "to=" + to, "to=" + to + "&code=A".repeat(61)]) {
    assert.equal(priceRequest(new URLSearchParams(query)), null);
  }
});

test("lookup is company scoped, uses posted non-returns through cutoff and preserves invoice currency and unit", async () => {
  const result = await invoicePrices("GR", to, ["A", "B"], async (path, params) => {
    const kind = path.includes("Purchase") ? "Purchase" : "Sales";
    assert.deepEqual(JSON.parse(params.filters), [["company", "=", "GR"], ["docstatus", "=", 1], ["is_return", "=", 0],
      ["posting_date", "<=", to], [kind + " Invoice Item", "stock_qty", ">", 0], [kind + " Invoice Item", "item_code", "in", ["A", "B"]]]);
    assert.equal(params.order_by, "posting_date desc, posting_time desc, creation desc, name desc");
    return { data: kind === "Purchase" ? [{ ...line, rate: "4.50", currency: "USD", uom: "Box" }] :
      [line, { ...line, idx: 3, rate: 0 }, { ...line, name: "INV-1", idx: 5, rate: 80 }] };
  });
  assert.deepEqual(result, [
    { code: "A", sale: { rate: 0, currency: "LYD", unit: "متر مربع", date: line.posting_date },
      purchaseSource: { date: line.posting_date, supplier: null },
      purchase: { rate: 4.5, currency: "USD", unit: "Box", date: line.posting_date } },
    { code: "B", sale: null, purchase: null, purchaseSource: undefined },
  ]);
});

test("a full page for one item does not hide old sales and a purchase failure does not discard sales", async () => {
  const result = await invoicePrices("GR", to, ["A", "B"], async (path, params) => {
    if (path.includes("Purchase")) throw Error("unavailable");
    const codes = JSON.parse(params.filters).at(-1).at(-1);
    if (codes.length === 2) return { data: Array(500).fill(line) };
    assert.deepEqual(codes, ["B"]);
    return { data: [{ ...line, item_code: "B", posting_date: "2024-02-01" }] };
  });
  assert.equal(result[0].purchase, "error");
  assert.equal(result[0].sale.rate, 12.34);
  assert.equal(result[1].sale.date, "2024-02-01");
});

test("unusable invoice data cannot be confused with a real zero or no history", async () => {
  for (const bad of [{ rate: null }, { rate: "" }, { currency: "" }, { posting_date: "2027-01-01" }, { item_code: "X" }]) {
    const [row] = await invoicePrices("GR", to, ["A"], async () => ({ data: [{ ...line, ...bad }] }));
    assert.equal(row.sale, "error");
  }
});

test("purchase date and supplier belong to the latest purchase, independent of sales and missing rates", async () => {
  const result = await invoicePrices("GR", to, ["A", "B", "C"], async (path, params) => {
    const purchase = path.includes("Purchase");
    const fields = JSON.parse(params.fields);
    assert.equal(fields.includes("supplier_name"), purchase);
    assert.equal(fields.includes("supplier"), purchase);
    return { data: purchase ? [
      { ...line, posting_date: "2026-10-01", supplier_name: "  الرخام  ", supplier: "S-1" },
      { ...line, posting_date: "2026-09-30", name: "OLD", supplier_name: "قديم" },
      { ...line, item_code: "B", supplier_name: " ", supplier: "S-2", rate: null },
    ] : [line] };
  });
  assert.deepEqual(result[0].purchaseSource, { date: "2026-10-01", supplier: "الرخام" });
  assert.equal(result[0].sale.date, line.posting_date);
  assert.equal(result[1].purchase, "error");
  assert.equal(result[1].purchaseSource.supplier, "S-2");
  assert.equal(result[2].purchaseSource, undefined);
});
