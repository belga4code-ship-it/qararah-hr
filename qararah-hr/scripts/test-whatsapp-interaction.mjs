import { test } from "node:test";
import assert from "node:assert/strict";
import { parseGroupInteraction, comparisonDates, formatGroupDetails, formatGroupComparison, buildGroupDetailsDocument } from "../src/lib/whatsapp-group-interaction.ts";
import { analyzeCustomerCollectionDetails } from "../src/lib/customer-group-detail.ts";
import { analyzeCustomerGroupCollections } from "../src/lib/customer-group-collections.ts";

test("interactive commands do not collide with numbered reports and accept Arabic numbers", () => {
  assert.deepEqual(parseGroupInteraction("تفاصيل المجموعة ١٢"), { kind: "details", index: 12 });
  assert.deepEqual(parseGroupInteraction("تفاصيل 1"), { kind: "details", index: 1 });
  assert.deepEqual(parseGroupInteraction("قارن بالشهر الماضي"), { kind: "compare" });
  assert.deepEqual(parseGroupInteraction("قارن ١٢"), { kind: "compare", index: 12 });
  assert.equal(parseGroupInteraction("10 السبعة"), null);
  assert.equal(parseGroupInteraction("0 10"), null);
});
test("partial months compare the same elapsed days, and complete months compare complete months", () => {
  assert.deepEqual(comparisonDates("2026-12-16"), { currentFrom: "2026-12-01", currentTo: "2026-12-16", previousFrom: "2026-11-01", previousTo: "2026-11-16" });
  assert.deepEqual(comparisonDates("2026-03-31"), { currentFrom: "2026-03-01", currentTo: "2026-03-31", previousFrom: "2026-02-01", previousTo: "2026-02-28" });
  assert.equal(comparisonDates("2026-01-12").previousTo, "2025-12-12");
  assert.throws(() => comparisonDates("2026-02-30"));
});
test("customer detail reconciles to group figures, separates credits and marks missing receipts unavailable", () => {
  const row = (party, invoiced, closing) => ({ party, customer_name: `اسم ${party}`, account_currency: "LYD",
    opening_balance: 0, invoiced_amount: invoiced, paid_amount: 0, return_amount: 0, closing_balance: closing });
  const periods = [{ month: "2026-11", to: "2026-11-30", rows: [row("A", 5.7, 10), row("B", 2, -2)] },
    { month: "2026-12", to: "2026-12-20", rows: [row("A", 7, 15), row("B", 0, -5)] }];
  const groups = new Map([["A", "مجموعة"], ["B", "مجموعة"]]);
  const receipts = [{ name: "P1", party: "A", posting_date: "2026-12-04", paid_amount: 6.8, paid_from_account_currency: "LYD" },
    { name: "P1", party: "A", posting_date: "2026-12-04", paid_amount: 6.8, paid_from_account_currency: "LYD" }];
  const detail = analyzeCustomerCollectionDetails(periods, receipts, groups);
  const summary = analyzeCustomerGroupCollections(periods, receipts, groups).rows[0];
  assert.equal(detail.reduce((a, b) => a + b.invoiced, 0), summary.totalInvoiced);
  assert.equal(detail.reduce((a, b) => a + b.closingDebt, 0), summary.closingDebt);
  assert.equal(detail.reduce((a, b) => a + b.closingCredit, 0), summary.closingCredit);
  assert.equal(detail.reduce((a, b) => a + b.cashReceived, 0), summary.totalCashReceived);
  assert.equal(detail.find(row => row.code === "A").returned, 0);
  const absentReturn = analyzeCustomerCollectionDetails([{ ...periods[0], rows: [{ ...periods[0].rows[0], return_amount: null }] }], receipts, groups);
  assert.equal(absentReturn[0].returned, null);
  const missing = analyzeCustomerCollectionDetails(periods, null, groups);
  assert(missing.every(row => row.cashReceived === null));
  const text = formatGroupDetails("السبعة", "2026-11-01", "2026-12-20", { group: "مجموعة", currency: "LYD" }, missing, []);
  assert.match(text, /التحصيل: غير متاح/);
  assert.match(text, /اسم A/);
  assert.doesNotMatch(text, /5\.7/);
});
test("comparison does not invent missing groups or zero unavailable receipts", () => {
  const row = { group: "أ", currency: "LYD", totalInvoiced: 20.9, totalCashReceived: null, closingDebt: 6.4 };
  const current = { branch: "السبعة", rows: [row], warnings: [] };
  const previous = { branch: "السبعة", rows: [], warnings: [] };
  const text = formatGroupComparison(current, previous, comparisonDates("2026-12-16"));
  assert.match(text, /التحصيل: غير متاح/);
  assert.match(text, /السابق: غير ظاهرة/);
  assert.doesNotMatch(text, /20\.9/);
});

test("a numbered comparison selects only the requested group and currency", () => {
  const group = name => ({ group: name, currency: "LYD", totalInvoiced: 9, totalCashReceived: 3, closingDebt: 1 });
  const current = { branch: "السبعة", rows: [group("أ"), group("ب")], warnings: [] };
  const previous = { branch: "السبعة", rows: [group("أ"), group("ب")], warnings: [] };
  const text = formatGroupComparison(current, previous, comparisonDates("2026-12-16"), { group: "أ", currency: "LYD" });
  assert.match(text, /• أ /); assert.doesNotMatch(text, /• ب /);
});

test("group details PDF orders customers by debt, includes returns and requests PDF only", () => {
  const customers = Array.from({ length: 230 }, (_, i) => ({ group: "أ", currency: "LYD", code: String(i), name: "عميل " + i, invoiced: i + .9, cashReceived: i === 0 ? null : i, closingDebt: 1, closingCredit: 0 }));
  customers[0].closingDebt = 500; customers[0].returned = 4.7;
  customers.push({ group: "ب", currency: "LYD", code: "B", name: "آخر", invoiced: 9999, cashReceived: 1, closingDebt: 0, closingCredit: 0 });
  const result = buildGroupDetailsDocument("sabaa", "السبعة", "2026-12-01", "2026-12-23", { group: "أ", currency: "LYD" }, customers, [], "2026-12-23T10:00:00Z");
  assert.deepEqual(result.document.formats, ["pdf"]); assert.equal(result.document.rows.length, 230);
  assert.equal(result.document.rows[0][1], "0"); assert.equal(result.document.rows[0][3], null);
  assert.equal(result.document.rows[0][6], 4.7); assert.equal(result.document.rows[1][1], "229");
  assert.match(result.text, /PDF/); assert.doesNotMatch(result.text, /عميل 229/);
});
