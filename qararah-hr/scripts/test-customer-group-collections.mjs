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
      paid_from_account_currency: "LYD", total_allocated_amount: 30 },
    { name: "PE-1", party: "A", posting_date: "2026-01-20", paid_amount: 30,
      paid_from_account_currency: "LYD", total_allocated_amount: 30 },
    { name: "PE-2", party: "A", posting_date: "2026-02-20", paid_amount: 45,
      paid_from_account_currency: "LYD", total_allocated_amount: 40 },
  ], new Map([["A", "مجموعة محمد"], ["B", "مجموعة محمد"]]));
  assert.equal(report.rows.length, 1);
  const row = report.rows[0];
  assert.equal(row.openingDebt, 100);
  assert.equal(row.openingCredit, 20);
  assert.equal(row.closingDebt, 70);
  assert.equal(row.closingCredit, 20);
  assert.equal(row.totalInvoiced, 50);
  assert.equal(row.totalCashReceived, 75);
  assert.equal(row.totalUnallocatedCash, 5);
  assert.equal(row.months[0].cashReceived, 30);
  assert.equal(row.months[0].receiptCount, 1);
  assert.equal(row.months[0].invoiced, 50);
  assert.equal(row.months[0].returned, 10);
  assert.equal(row.months[1].ledgerPaid, 40);
  assert.equal(row.months[1].cashReceived, 45);
  assert.equal(row.months[1].unallocatedCash, 5);
  assert.ok(row.months[0].notes.some(note => note.includes("دين") && note.includes("A")));
  assert.ok(row.months[0].notes.some(note => note.includes("رصيد دائن") && note.includes("B")));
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
  assert.equal(report.rows[0].totalUnallocatedCash, null);
  assert.equal(report.rows[0].totalNonCashAdjustments, null);
  assert.ok(report.rows[0].months[0].notes.some(note => note.includes("غير متاحة")));
  assert.ok(report.warnings.some(warning => warning.includes("لا يطابق افتتاحه")));
  assert.ok(report.warnings.some(warning => warning.includes("غير متاح")));
});

test("a group note explains separate customer debts, advances and ledger adjustments", () => {
  const account = (party, opening, invoiced, paid, closing) => ({ party, account_currency: "LYD",
    opening_balance: opening, invoiced_amount: invoiced, paid_amount: paid,
    return_amount: 0, closing_balance: closing });
  const report = analyzeCustomerGroupCollections([{ month: "2026-09", to: "2026-09-30", rows: [
    account("كمال", 0, 3912.362, 0, 3912.362),
    account("محمد", 0, 4202.638, 3000, 1202.638),
    account("عبد العزيز", 0, 15.053, 0, 15.053),
    account("عزام", 0, 0, 5600, -5600),
    account("نوري", 0, 0, 0.004, -0.004),
    account("تسوية", 0, 73.93, 62.89, 0),
  ] }], [
    { name: "PE-1", party: "عزام", posting_date: "2026-09-20", paid_amount: 5600,
      paid_from_account_currency: "LYD", total_allocated_amount: 0 },
    { name: "PE-2", party: "محمد", posting_date: "2026-09-30", paid_amount: 3000,
      paid_from_account_currency: "LYD", total_allocated_amount: 3000 },
  ], new Map(["كمال", "محمد", "عبد العزيز", "عزام", "نوري", "تسوية"]
    .map(name => [name, "إسماعيل"])));
  const month = report.rows[0].months[0];
  assert.equal(month.closingDebt, 5130.053);
  assert.ok(Math.abs(month.closingCredit - 5600.004) < 0.00001);
  assert.equal(month.unallocatedCash, 5600);
  assert.ok(Math.abs((month.nonCashAdjustments ?? 0) - 73.934) < 0.00001);
  assert.ok(month.notes.some(note => note.includes("كمال") && note.includes("محمد") && note.includes("عبد العزيز")));
  assert.ok(month.notes.some(note => note.includes("عزام") && note.includes("دون فواتير")));
  assert.ok(month.notes.some(note => note.includes("كشف الذمم") && note.includes("إيصالات القبض")));
  assert.ok(month.notes.some(note => note.includes("تسويات أو خصومات")));
});

test("invalid allocation never becomes a guessed unallocated receipt", () => {
  const report = analyzeCustomerGroupCollections([{ month: "2026-09", to: "2026-09-30", rows: [{
    party: "A", account_currency: "LYD", opening_balance: 0, invoiced_amount: 0,
    paid_amount: 100, return_amount: 0, closing_balance: -100,
  }] }], [{ name: "PE-1", party: "A", posting_date: "2026-09-20", paid_amount: 100,
    paid_from_account_currency: "LYD", total_allocated_amount: 150 }], new Map([["A", "مجموعة محمد"]]));
  assert.equal(report.rows[0].months[0].cashReceived, 100);
  assert.equal(report.rows[0].months[0].unallocatedCash, null);
  assert.ok(report.warnings.some(warning => warning.includes("لا تطابق المبلغ المدفوع")));
});
