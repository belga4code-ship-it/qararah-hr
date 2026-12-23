import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeGroupReconciliation } from "../src/lib/customer-group-reconciliation.ts";

test("reconciles invoicing, payments, returns and unclassified movements without subtracting receipts twice", () => {
  const result = summarizeGroupReconciliation([{ openingNet: 100000, closingNet: 113000,
    invoiced: 50000, ledgerPaid: 30000, returned: 5000, otherChanges: -2000, cashReceived: 28000 }]);
  assert.equal(result.calculatedClosing, 113000);
  assert.equal(result.continuityDifference, 0);
  assert.equal(result.receiptDifference, 2000);
  assert.equal(result.otherChanges, -2000);
});
test("preserves missing receipts and exposes breaks between months", () => {
  const result = summarizeGroupReconciliation([
    { openingNet: 100, closingNet: 80, invoiced: 0, ledgerPaid: 20, returned: 0, otherChanges: 0, cashReceived: 20 },
    { openingNet: 70, closingNet: 60, invoiced: 0, ledgerPaid: 10, returned: 0, otherChanges: 0, cashReceived: null },
  ]);
  assert.equal(result.cashReceived, null);
  assert.equal(result.receiptDifference, null);
  assert.equal(result.continuityDifference, -10);
});
