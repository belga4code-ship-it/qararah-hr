import { test } from "node:test";
import assert from "node:assert/strict";
import {
  invoiceSummary,
  period,
  previous,
  totals,
  days,
  change,
  selectedBranches,
  topDebtors,
} from "../src/lib/sales-command.ts";

const range = { from: "2026-01-01", to: "2026-01-02" };
function bill(customer, base_net_total, posting_date = range.from) {
  return {
    customer,
    customer_name: customer,
    base_net_total,
    posting_date,
    is_return: Number(base_net_total < 0),
  };
}
const invoices = invoiceSummary(
  [bill("A", -20), bill("A", 100), bill("B", 60)],
  [bill("A", 20, "2025-12-30"), bill("C", 50, "2025-12-31")],
  range,
);
const branch = {
  bills: invoices,
  profit: 14,
  payments: 90,
  currency: "LYD",
  stock: null,
  items: null,
  debts: null,
};
test("Saturday week start, leap day, and equal inclusive comparison across years", () => {
  assert.equal(period(2, "2026-01-02").from, "2025-12-27");
  assert.equal(period(1, "2024-03-01").from, "2024-02-29");
  assert.deepEqual(previous(range), { from: "2025-12-30", to: "2025-12-31" });
  assert.equal(days(period(4, "2024-12-31")).length, 366);
});
test("Returns reduce net sales without inflating invoice or customer counts", () => {
  assert.equal(invoices.sales, 140);
  assert.deepEqual(Object.values(invoices.daily), [140, 0]);
  assert.equal(invoices.buyers[0].value, 80);
  assert.equal(invoices.lost[0].name, "C");
  const t = totals([branch]);
  assert.equal(t.growth, 100);
  assert.equal(t.customers.value, 2);
  assert.equal(t.invoices.value, 2);
  assert.equal(t.average.value, 80);
  assert.equal(t.margin.value, 10);
});
test("Only paired branches contribute to growth and margin; empty results differ from outages", () => {
  const extra = invoiceSummary([bill("D", 300)], null, range);
  const t = totals([
    branch,
    { ...branch, bills: extra, profit: null },
    { ...branch, bills: null, profit: 100 },
  ]);
  assert.equal(t.sales.value, 440);
  assert.equal(t.pairs, 1);
  assert.equal(t.margin.value, 10);
  assert.equal(t.growth, 100);
  assert.equal(t.debts.value, null);
  assert.equal(totals([]).sales.value, null);
  assert.equal(
    totals([{ ...branch, bills: invoiceSummary([], [], range) }]).sales.value,
    0,
  );
  assert.equal(change(9, 0), null);
  assert.throws(() => invoiceSummary([bill("A", NaN)], null, range));
});
test("Multi-branch selection scopes sales and current debt, without duplicate or unknown branches", () => {
  const rows = ["holding", "sabaa", "ain_zara"].map((id, i) => ({
    id, name: id, configured: true,
    report: { ...branch, debts: { total: [9999, 50, 70][i], customers: [] } },
  }));
  const selected = selectedBranches(rows, ["sabaa", "ain_zara", "sabaa", "unknown"]);
  const result = totals(selected.map(r => r.report));
  assert.equal(result.sales.value, 280);
  assert.equal(result.debts.value, 120);
  assert.deepEqual(selectedBranches(rows, []), []);
});

test("Top ten balances keep distinct accounts and payment details across branches", () => {
  const rows = ["sabaa", "ain_zara"].map((name, i) => ({
    name, report: { debts: { customers: Array.from({length: 8}, (_, j) => ({
      name: "Customer " + j, balance: 100 - 2*j + i, daysSincePayment: i ? 0 : null,
      purchase: { date: "2024-02-03", amount: 42 },
    })) } },
  }));
  const ranking = topDebtors([...rows, {name: "unavailable"}]);
  assert.deepEqual(ranking.map(r => r.balance), [101,100,99,98,97,96,95,94,93,92]);
  assert.equal(ranking[0].branch, "ain_zara");
  assert.equal(ranking[0].daysSincePayment, 0);
  assert.equal(ranking[1].daysSincePayment, null);
  assert.equal(ranking[1].purchase.amount, 42);
});
