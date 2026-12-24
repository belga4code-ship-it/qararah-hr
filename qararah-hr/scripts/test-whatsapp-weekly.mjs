import test from "node:test";
import assert from "node:assert/strict";
import { previousWeeks, formatWeeklyBranch } from "../src/lib/whatsapp-weekly-policy.ts";

test("Saturday compares complete Saturday to Thursday periods across years", () => {
  assert.deepEqual(previousWeeks("2027-01-02"), { current: { from: "2026-12-26", to: "2026-12-31" }, previous: { from: "2026-12-19", to: "2026-12-24" } });
  assert.throws(() => previousWeeks("2026-12-25"));
});
test("weekly report separates currencies and missing periods and receipts", () => {
  const dates = previousWeeks("2026-12-26");
  const report = { receiptsAvailable: false, warnings: [], rows: [
    { currency: "LYD", totalInvoiced: 30.9, totalCashReceived: null, closingDebt: 40.6 },
    { currency: "USD", totalInvoiced: 10.2, totalCashReceived: null, closingDebt: 4 },
  ] };
  const text = formatWeeklyBranch("السبعة", dates, report, null);
  assert.match(text, /الأسبوع السابق غير متاح/); assert.match(text, /LYD/); assert.match(text, /USD/);
  assert.match(text, /إيصالات القبض: غير متاح/); assert.doesNotMatch(text, /30\.9/);
});
