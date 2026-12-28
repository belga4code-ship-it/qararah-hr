import assert from "node:assert/strict";
import { test } from "node:test";
import { analyzeAnnualCustomers, analyzeCustomerGroupCollections } from "../src/lib/customer-group-collections.ts";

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
      paid_from_account_currency: "LYD" },
    { name: "PE-2", party: "محمد", posting_date: "2026-09-30", paid_amount: 3000,
      paid_from_account_currency: "LYD" },
  ], new Map(["كمال", "محمد", "عبد العزيز", "عزام", "نوري", "تسوية"]
    .map(name => [name, "إسماعيل"])));
  const month = report.rows[0].months[0];
  assert.equal(month.closingDebt, 5130.053);
  assert.ok(Math.abs(month.closingCredit - 5600.004) < 0.00001);
  assert.ok(Math.abs((month.nonCashAdjustments ?? 0) - 73.934) < 0.00001);
  assert.ok(month.notes.some(note => note.includes("كمال") && note.includes("محمد") && note.includes("عبد العزيز")));
  assert.ok(month.notes.some(note => note.includes("عزام") && note.includes("رصيد دائن")));
  assert.ok(month.notes.some(note => note.includes("كشف الذمم") && note.includes("إيصالات القبض")));
  assert.ok(month.notes.some(note => note.includes("حركات أخرى غير مصنفة")));
});

test("annual customer statement separates same names, currencies and receipts from ledger payments", () => {
  const ledger = (party, currency, opening, invoiced, paid, returned, closing) => ({
    party, account_currency: currency, opening_balance: opening, invoiced_amount: invoiced,
    paid_amount: paid, return_amount: returned, closing_balance: closing,
  });
  const months = [
    { month: "2026-01", to: "2026-01-31", rows: [ledger("A", "LYD", 100, 70, 30, 10, 130),
      ledger("B", "LYD", 20, 0, 40, 0, -20), ledger("A", "USD", 0, 40, 0, 0, 40)] },
    { month: "2026-02", to: "2026-02-15", rows: [ledger("A", "LYD", 130, 20, 15, 0, 135),
      ledger("B", "LYD", -20, 0, 0, 0, -20), ledger("A", "USD", 40, 0, 0, 0, 40)] },
  ];
  const receipt = { name: "P1", party: "A", posting_date: "2026-01-20", paid_amount: 35, paid_from_account_currency: "LYD" };
  const directory = new Map([["A", "زبون"], ["B", "زبون"]]);
  const { rows } = analyzeAnnualCustomers(months, [receipt, receipt,
    { ...receipt, name: "P2", posting_date: "2026-02-01", paid_amount: 15 },
    { ...receipt, name: "P3", party: "C" }], directory);
  assert.equal(rows.length, 4);
  const a = rows.find(r => r.customerCode === "A" && r.currency === "LYD");
  assert.deepEqual([a.openingDebt, a.totalInvoiced, a.totalCashReceived, a.closingDebt], [100, 90, 50, 135]);
  assert.deepEqual(a.months.map(m => m.cashReceived), [35, 15]);
  assert.equal(rows.find(r => r.customerCode === "B").closingCredit, 20);
  assert.equal(rows.find(r => r.customerCode === "C").totalCashReceived, 35);
  assert.equal(rows.find(r => r.currency === "USD").totalCashReceived, 0);
  assert.equal(analyzeAnnualCustomers(months, null, directory).rows[0].totalCashReceived, null);
});

test("annual customers rank by closing debt across currencies, with credits last", () => {
  const account = (party, account_currency, closing_balance) => ({
    party, account_currency, closing_balance, opening_balance: closing_balance,
    invoiced_amount: 0, paid_amount: 0, return_amount: 0,
  });
  const { rows } = analyzeAnnualCustomers([{ month: "2026-01", to: "2026-01-31",
    rows: [account("A", "LYD", 40), account("B", "LYD", -30),
      account("C", "USD", 200), account("D", "LYD", 100)] }], [], new Map());
  assert.deepEqual(rows.map(row => row.customerCode), ["C", "D", "A", "B"]);
  assert.deepEqual(rows.map(row => row.closingDebt), [200, 100, 40, 0]);
});
