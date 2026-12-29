import assert from "node:assert/strict";
import { test } from "node:test";
import { collectionSummary } from "../src/lib/collection-summary.ts";

const account = (code, debt, currency = "LYD") => ({
  customerCode: code, group: "زبون " + code, currency, closingDebt: Math.max(debt, 0),
  closingCredit: Math.max(-debt, 0), totalInvoiced: 400, totalCashReceived: 300,
});
const source = [account("A", 5000), account("A", 2000, "USD"), account("B", 1000),
  account("C", 999.999), account("D", 0), account("E", -100), account("F", 50, "USD")];

test("manager totals exclude small balances, zero and credits, preserving order and the exact threshold", () => {
  const result = collectionSummary(source, 1000);
  assert.deepEqual(result.rows.map(r => r.closingDebt), [5000, 2000, 1000]);
  assert.equal(result.count, 2);
  assert.deepEqual(result.currencies.get("LYD"), { sales: 800, received: 600, debt: 6000, net: 6000, excluded: 999.999 });
  assert.equal(result.currencies.get("USD").excluded, 50);
  assert.equal(collectionSummary(source, 0).rows.length, 5);
  assert.equal(collectionSummary(source, 5000).rows.length, 1);
  assert.deepEqual(collectionSummary(source, null).rows, source);
});

test("search applies to excluded totals and missing receipts remain unavailable", () => {
  const result = collectionSummary(source, 1000, " c ");
  assert.equal(result.count, 0);
  assert.equal(result.currencies.get("LYD").excluded, 999.999);
  assert.equal(result.currencies.size, 1);
  const absent = collectionSummary([{ ...source[0], totalCashReceived: null }], 1000);
  assert.equal(absent.currencies.get("LYD").received, null);
});
