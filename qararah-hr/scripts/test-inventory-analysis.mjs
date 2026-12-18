import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeInventory, replacementCost } from "../src/lib/inventory-analysis.ts";

const options = { from: "2026-06-01", to: "2026-12-18", oldDollar: 7, currentDollar: 11.5,
  loadingPercent: 0, slowPercent: 10, targetCoverageMonths: 2 };
const source = { kind: "live", fetchedAt: "2026-12-18T12:00:00Z", asOf: options.to };
const stock = (code, warehouse, opening, incoming, outgoing, qty, value) => ({ item_code: code,
  item_name: code, item_group: "رخام", warehouse, stock_uom: "م2", opening_qty: opening,
  in_qty: incoming, out_qty: outgoing, bal_qty: qty, bal_val: value });
const input = (stockRows, ledger = [], sales = []) => [{ id: "enbaak", name: "انباك", stock: stockRows,
  ledger, sales, source }];

test("internal warehouse transfers do not create branch sales or double count stock", () => {
  const ledger = [
    { item_code: "A", warehouse: "الرئيسي", posting_date: "2026-08-01", voucher_type: "Stock Entry", voucher_no: "STE-1", actual_qty: -5, out_qty: 5 },
    { item_code: "A", warehouse: "القص", posting_date: "2026-08-01", voucher_type: "Stock Entry", voucher_no: "STE-1", actual_qty: 5, in_qty: 5 },
  ];
  const report = analyzeInventory(input([stock("A", "الرئيسي", 10, 0, 5, 5, 500),
    stock("A", "القص", 0, 5, 0, 5, 700)], ledger), options);
  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].qty, 10);
  assert.equal(report.items[0].value, 1200);
  assert.equal(report.items[0].unitCost, 120);
  assert.equal(report.items[0].lastOut, null);
  assert.equal(report.items[0].status, "stagnant");
  assert.equal(report.summary.stagnantValue, 1200);
  assert.equal(report.summary.targetValue, 1200);
});

test("recently received stock is not classified as six-month stagnant", () => {
  const ledger = [{ item_code: "B", warehouse: "الرئيسي", posting_date: "2026-12-01", voucher_type: "Purchase Receipt",
    voucher_no: "PR-1", actual_qty: 10, in_qty: 10 }];
  const report = analyzeInventory(input([stock("B", "الرئيسي", 0, 10, 0, 10, 1000)], ledger), options);
  assert.equal(report.items[0].status, "recent");
  assert.equal(report.items[0].daysWithoutSale, 17);
  assert.equal(report.summary.stagnantValue, 0);
});

test("returns reduce net demand while last positive sale remains recorded", () => {
  const ledger = [
    { item_code: "C", warehouse: "الرئيسي", posting_date: "2026-10-01", voucher_type: "Delivery Note", voucher_no: "DN-1", actual_qty: -2, out_qty: 2 },
    { item_code: "C", warehouse: "الرئيسي", posting_date: "2026-10-10", voucher_type: "Delivery Note", voucher_no: "DN-R1", actual_qty: 1, in_qty: 1 },
  ];
  const sales = [
    { item_code: "C", posting_date: "2026-10-01", stock_qty: 2 },
    { item_code: "C", posting_date: "2026-10-10", stock_qty: -1 },
  ];
  const report = analyzeInventory(input([stock("C", "الرئيسي", 100, 1, 2, 99, 990)], ledger, sales), options);
  assert.equal(report.items[0].netSold, 1);
  assert.equal(report.items[0].lastSale, "2026-10-01");
  assert.equal(report.items[0].status, "slow");
  assert.equal(report.summary.slowValue, 990);
});

test("a return from an earlier sale does not become a data error or a new sale", () => {
  const ledger = [{ item_code: "R", warehouse: "الرئيسي", posting_date: "2026-10-10", voucher_type: "Sales Invoice",
    voucher_no: "RET-1", actual_qty: 1, in_qty: 1 }];
  const sales = [{ item_code: "R", posting_date: "2026-10-10", stock_qty: -1 }];
  const report = analyzeInventory(input([stock("R", "الرئيسي", 9, 1, 0, 10, 100)], ledger, sales), options);
  assert.equal(report.items[0].status, "stagnant");
  assert.equal(report.items[0].netSold, -1);
  assert.equal(report.items[0].issues.length, 0);
  assert.equal(report.summary.partial, false);
});

test("a material issue does not count as a sale but prevents a no-out classification", () => {
  const ledger = [{ item_code: "M", warehouse: "الرئيسي", posting_date: "2026-09-01", voucher_type: "Stock Entry",
    voucher_no: "ISS-1", actual_qty: -2, out_qty: 2 }];
  const report = analyzeInventory(input([stock("M", "الرئيسي", 12, 0, 2, 10, 100)], ledger), options);
  assert.equal(report.items[0].status, "no_sale");
  assert.equal(report.items[0].noOutPeriod, false);
  assert.equal(report.summary.stagnantValue, 0);
  assert.equal(report.summary.noSaleValue, 100);
});

test("stock reconciliation uses warehouse balance after the entry, even when actual_qty is zero", () => {
  const ledger = [
    { item_code: "S", warehouse: "مواد التشغيل", posting_date: "2026-07-01",
      voucher_type: "Stock Reconciliation", voucher_no: "REC-1", actual_qty: 0, qty_after_transaction: 0 },
    { item_code: "S", warehouse: "الرئيسي", posting_date: "2026-08-01",
      voucher_type: "Purchase Invoice", voucher_no: "PI-1", actual_qty: 100, qty_after_transaction: 100 },
    { item_code: "S", warehouse: "الرئيسي", posting_date: "2026-09-01",
      voucher_type: "Stock Entry", voucher_no: "ISS-1", actual_qty: -25, qty_after_transaction: 75 },
  ];
  const report = analyzeInventory(input([stock("S", "مواد التشغيل", 135, 0, 135, 0, 0),
    stock("S", "الرئيسي", 0, 100, 25, 75, 750)], ledger), options);
  assert.equal(report.items[0].issues.length, 0);
  assert.equal(report.items[0].qualifiedOutQty, 160);
  assert.equal(report.items[0].qty, 75);
});

test("missing sales history and zero quantity with value cannot become stagnant value", () => {
  const report = analyzeInventory(input([stock("D", "الرئيسي", 10, 0, 0, 10, 100),
    stock("E", "الرئيسي", 0, 0, 0, 0, 50)], null, null), options);
  assert.equal(report.items.find(item => item.code === "D")?.status, "unconfirmed");
  assert.equal(report.items.find(item => item.code === "E")?.unitCost, null);
  assert.equal(report.summary.stagnantValue, 0);
  assert.equal(report.summary.totalValue, 100);
  assert.equal(report.summary.excludedValue, 50);
});

test("replacement cost respects imported share and leaves local costs unchanged", () => {
  const imported = { origin: "imported", dollarShare: 100 };
  for (const [oldCost, expected] of [[194, 318.7142857142857], [239, 392.6428571428571],
    [909, 1493.357142857143], [744, 1222.2857142857142], [800, 1314.2857142857142]]) {
    assert.ok(Math.abs(replacementCost(oldCost, imported, 7, 11.5, 0).cost - expected) < 1e-9);
  }
  assert.equal(replacementCost(140, { origin: "local", dollarShare: 0 }, 7, 11.5, 0).cost, 140);
  assert.equal(replacementCost(100, { origin: "unknown", dollarShare: 100 }, 7, 11.5, 0).cost, null);
  assert.ok(Math.abs(replacementCost(100, { origin: "imported", dollarShare: 50 }, 7, 11.5, 0).cost - 132.14285714285714) < 1e-9);
});

test("piece area and selling price conversion use only supplied ERPNext factors", () => {
  const row = { ...stock("T", "الرئيسي", 10, 0, 0, 10, 2390), stock_uom: "قطعة" };
  const base = input([row]);
  base[0].areas = { T: 0.36 };
  base[0].prices = { T: { rate: 663.8888888889, unit: "متر مربع", currency: "LYD",
    priceList: "جملة", conversionFactor: 1 / 0.36 } };
  const result = analyzeInventory(base, options).items[0];
  assert.ok(Math.abs(result.costPerM2 - 663.8888888889) < 1e-9);
  assert.ok(Math.abs(result.currentSellingPrice - 239) < 1e-9);
  base[0].prices.T.conversionFactor = null;
  const missing = analyzeInventory(base, options).items[0];
  assert.equal(missing.currentSellingPrice, null);
  assert.match(missing.sellingPriceNote, /معامل تحويل/);
});
