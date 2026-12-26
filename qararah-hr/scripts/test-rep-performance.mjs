import assert from "node:assert/strict";
import { test } from "node:test";
import { performance, monthRange, approvedCustomerGroups, repCustomerAccounts } from "../src/lib/rep-performance.ts";

import { analyzeCustomerGroupCollections } from "../src/lib/customer-group-collections.ts";

const team = [
  { person: "A", percent: 60 },
  { person: "B", percent: 40 },
];
const bill = {
  id: "F1",
  customer: "C1",
  date: "2026-03-01",
  group: "retail",
  net: 1000,
  original: "",
  returned: false,
  discount: 50,
  team,
};
const run = (data) =>
  performance({
    month: "2026-03",
    bills: [bill],
    references: [],
    collections: { byRep: new Map([["A", 0], ["B", 0]]), unassigned: 0 },
    ledgerPayments: null,
    debts: null,
    existing: new Set(),
    profits: new Map(),
    settings: {},
    ...data,
  });

test("Shared invoices, original returns, gross margin inputs, monthly targets", () => {
  const { reps, audit } = run({
    bills: [
      bill,
      { ...bill, id: "R", team: [], original: "F1", returned: true, net: -100 },
      { ...bill, date: "2026-02-01", id: "F0", net: 500 },
    ],
    debts: new Map([["A", 120], ["B", 80]]),
    profits: new Map([
      ["F1", 320],
      ["R", -20],
    ]),
    settings: { groups: { retail: "wrong" }, targets: { "2026-03": { A: 600 } } },
  });
  assert.equal(reps.length, 2);
  assert.equal(reps[0].sales, 540);
  assert.equal(reps[1].sales, 360);
  assert.equal(reps[0].discount, 30);
  assert.equal(reps[0].returns, 60);
  assert.equal(reps[0].profit, 180);
  assert.equal(reps[0].growth, 80);
  assert.equal(reps[0].achievement, 90);
  assert.equal(reps[0].due, 120);
  assert.equal(reps[0].count, 1);
  assert.equal(reps[0].fresh, 1);
  assert.equal(audit.total, 900);
  assert.equal(audit.original, 1);
  assert.equal(audit.linked, 2);
});
test("Missing, duplicate and incorrect allocations are never credited or silently normalized", () => {
  const bad = [[], null, [team[0]], [team[0], { person: "A", percent: 40 }], [{ person: "", percent: 100 }]];
  const { audit, reps } = run({ bills: bad.map((team, i) => ({ ...bill, id: String(i), team })) });
  assert.equal(reps.length, 0);
  assert.equal(audit.unassigned, 5000);
  assert.equal(audit.missing, 1);
  assert.equal(audit.invalid, 4);
  assert.throws(() => run({ bills: [bill, bill] }));
});
test("Explicit group mapping applies only to empty teams and never to an unrelated return", () => {
  const { audit, reps } = run({
    bills: [
      { ...bill, team: [] },
      { ...bill, id: "F2", team: null },
      { ...bill, id: "R", customer: "other", team: [], returned: true, original: "F1", net: -100 },
    ],
    settings: { groups: { retail: "Sales 1" } },
    collections: null,
    existing: null,
  });
  assert.equal(audit.group, 1);
  assert.equal(audit.unassigned, 900);
  assert.equal(reps[0].person, "Sales 1");
  for (const key of ["fresh", "paid", "profit", "achievement"]) assert.equal(reps[0][key], null);
});
test("Repeat customers, missing profit rows and zero values stay distinct", () => {
  const { reps } = run({
    bills: [bill, { ...bill, id: "F2" }],
    existing: new Set(["C1"]),
    profits: new Map([["F1", 50]]),
  });
  assert.equal(reps[0].customers, 1);
  assert.equal(reps[0].fresh, 0);
  assert.equal(reps[0].paid, 0);
  assert.equal(reps[0].profit, null);
});
test("Month comparisons handle year boundaries, partial months and leap years", () => {
  assert.equal(monthRange("2026-01", "2026-01-14").previousTo, "2025-12-14");
  assert.equal(monthRange("2024-03", "2024-03-30").previousTo, "2024-02-29");
  assert.equal(monthRange("2024-02", "2026-02-01").to, "2024-02-29");
  assert.throws(() => monthRange("2026-13", "2026-01-14"));
  assert.throws(() => monthRange("2026-04", "2026-01-14"));
});


test("Only reviewed person-named groups are attributed in their own branch", () => {
  const groups = approvedCustomerGroups("enbaak");
  const { audit, reps } = run({
    bills: [
      { ...bill, team: [], group: "معتز ثابت" },
      { ...bill, id: "F2", team: [], group: "مجموعة عملاء فرع طريق الثمانية" },
      { ...bill, id: "F3", team: null, group: "معتز ثابت" },
    ],
    settings: { groups },
  });
  assert.equal(audit.group, 1);
  assert.equal(audit.unassigned, 2000);
  assert.equal(reps[0].person, "معتز ثابت");
  assert.equal(approvedCustomerGroups("holding")["مديونية مصانع الشركة"], undefined);
  assert.equal(approvedCustomerGroups("tameer")["معتز ثابت"], undefined);
});


test("Customer ledger debts stay independent of monthly invoices and missing ledgers stay unknown", () => {
  const result = run({ debts: new Map([["A", 450], ["B", 0], ["debt only", 75]]) });
  assert.equal(result.reps.find(rep => rep.person === "A").due, 450);
  assert.equal(result.reps.find(rep => rep.person === "B").due, 0);
  assert.equal(result.reps.find(rep => rep.person === "debt only").due, 75);
  assert.equal(run({ debts: null }).reps[0].due, null);
  assert.equal(run({ debts: new Map([["A", 450]]) }).reps.find(rep => rep.person === "B").due, null);
});


test("Receipts follow the current customer group even when they have no invoice or were entered by another user", () => {
  const rows = [{ month: "2026-03", to: "2026-03-31", rows: [
    { party: "C1", customer_group: "Previous group", account_currency: "LYD",
      opening_balance: 200, closing_balance: 70, invoiced_amount: 0, paid_amount: 130, return_amount: 0 },
  ] }];
  const groups = new Map([["C1", "Group A"], ["C2", "General"], ["C3", "Group B"]]);
  const paid = [
    { name: "P1", party: "C1", posting_date: "2026-03-05", paid_amount: 100,
      paid_from_account_currency: "LYD", owner: "clerk" },
    { name: "P2", party: "C2", posting_date: "2026-03-06", paid_amount: 30, paid_from_account_currency: "LYD" },
    { name: "P3", party: "C3", posting_date: "2026-03-07", paid_amount: 25, paid_from_account_currency: "LYD" },
  ];
  const report = analyzeCustomerGroupCollections(rows, paid, groups);
  const accounts = repCustomerAccounts({ ...report, receiptsAvailable: true }, { "Group A": "A", "Group B": "B" }, "LYD");
  const result = run({ ...accounts, bills: [] });
  assert.equal(result.reps.find(rep => rep.person === "A").paid, 100);
  assert.equal(result.reps.find(rep => rep.person === "A").ledgerPaid, 130);
  assert.equal(result.reps.find(rep => rep.person === "A").due, 70);
  assert.equal(result.reps.find(rep => rep.person === "B").paid, 25);
  assert.equal(result.audit.unassignedReceipts, 30);
});
