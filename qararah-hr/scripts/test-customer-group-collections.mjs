import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeCustomerGroupCollections } from "../src/lib/customer-group-collections.ts";

test("monthly group debt and receipts stay separate across invoices, returns and credits", () => {
  const account = (party, opening, invoiced, paid, returned, closing) => ({ party,
    account_currency: "LYD", opening_balance: opening, invoiced_amount: invoiced,
    paid_amount: paid, return_amount: returned, closing_balance: closing });
  const report = analyzeCustomerGroupCollections([
    { month: "2026-01", to: "2026-01-31", rows: [account("A", 100, 50, 30, 10, 110),
      account("B", -20, 0, 0, 0, -20)] },
    { month: "2026-02", to: "2026-02-28", rows: [account("A", 110, 0, 40, 0, 70),
      account("B", -20, 0, 0, 0, -20)] },
  ], [
    { name: "PE-1", party: "A", posting_date: "2026-01-20", paid_amount: 30,
      paid_from_account_currency: "LYD" },
    { name: "PE-1", party: "A", posting_date: "2026-01-20", paid_amount: 30,
      paid_from_account_currency: "LYD" },
    { name: "PE-2", party: "A", posting_date: "2026-02-20", paid_amount: 45,
      paid_from_account_currency: "LYD" },
  ], new Map([["A", "مجموعة محمد"], ["B", "مجموعة محمد"]]));
  assert.equal(report.rows.length, 1);
  const row = report.rows[0];
  assert.equal(row.openingDebt, 100);
  assert.equal(row.openingCredit, 20);
  assert.equal(row.closingDebt, 70);
  assert.equal(row.closingCredit, 20);
  assert.equal(row.totalInvoiced, 50);
  assert.equal(row.totalCashReceived, 75);
  assert.equal(row.months[0].cashReceived, 30);
  assert.equal(row.months[0].receiptCount, 1);
  assert.equal(row.months[0].invoiced, 50);
  assert.equal(row.months[0].returned, 10);
  assert.equal(row.months[1].ledgerPaid, 40);
  assert.equal(row.months[1].cashReceived, 45);
  assert.deepEqual(report.warnings, []);
});

test("missing receipts are unavailable and broken monthly continuity is flagged", () => {
  const base = { party: "A", account_currency: "LYD", invoiced_amount: 0,
    paid_amount: 0, return_amount: 0 };
  const report = analyzeCustomerGroupCollections([
    { month: "2026-01", to: "2026-01-31", rows: [{ ...base, opening_balance: 100, closing_balance: 100 }] },
    { month: "2026-02", to: "2026-02-28", rows: [{ ...base, opening_balance: 90, closing_balance: 90 }] },
  ], null, new Map([["A", "مجموعة محمد"]]));
  assert.equal(report.rows[0].months[0].cashReceived, null);
  assert.equal(report.rows[0].totalCashReceived, null);
  assert.ok(report.warnings.some(warning => warning.includes("لا يطابق افتتاحه")));
  assert.ok(report.warnings.some(warning => warning.includes("غير متاح")));
});
