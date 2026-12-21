import assert from "node:assert/strict";
import { test } from "node:test";
import { combineCustomerGroupSalesAndDebts, customerGroupPdfHighlights, rankCustomerGroupSales,
  summarizeCustomerGroupDebts } from "../src/lib/customer-group-sales.ts";

test("customer group ranking counts parent sales only once", () => {
  const groups = rankCustomerGroupSales([
    { entity: "جميع مجموعات العملاء", indent: 0, total: 1551540.712 },
    { entity: "مجموعة طريق الثمانية", indent: 1, total: 961752.687 },
    { entity: "احمد اسماعيل", indent: 2, total: 314111.927 },
    { entity: "يوسف بالقاسم", indent: 2, total: 309968.331 },
    { entity: "معتز ثابت", indent: 2, total: 219893.252 },
    { entity: "مجموعة الفروع", indent: 1, total: 589788.025 },
  ]);
  assert.equal(groups.length, 5);
  assert.equal(groups[0].name, "مجموعة الفروع");
  const parent = groups.find(group => group.name === "مجموعة طريق الثمانية");
  assert.ok(parent?.hasChildren);
  assert.ok(Math.abs(parent.directSales - 117779.177) < 0.000001);
  assert.ok(Math.abs(groups.reduce((sum, group) => sum + group.directSales, 0) - 1551540.712) < 0.000001);
});

test("customer group debts keep currencies and customer credits separate", () => {
  const groups = summarizeCustomerGroupDebts([
    { group: "محمد الشبة", currency: "LYD", balance: 120, overdue: 40 },
    { group: "محمد الشبة", currency: "LYD", balance: 80, overdue: 20 },
    { group: "محمد الشبة", currency: "USD", balance: 10, overdue: 2 },
    { group: "مجموعة أخرى", currency: "LYD", balance: 50, overdue: 0 },
  ], [{ group: "محمد الشبة", currency: "LYD", balance: 30 }], true);
  const sabaa = groups.get("محمد الشبة");
  assert.deepEqual(sabaa?.find(row => row.currency === "LYD"), {
    name: "محمد الشبة", currency: "LYD", balance: 200, overdue: 60, credits: 30, customers: 2,
  });
  assert.equal(sabaa?.find(row => row.currency === "USD")?.balance, 10);
  assert.equal(groups.get("مجموعة أخرى")?.[0].balance, 50);
});

test("missing aging is unavailable, not zero overdue", () => {
  const groups = summarizeCustomerGroupDebts([
    { group: "محمد الشبة", currency: "LYD", balance: 120, overdue: null },
  ], [], false);
  assert.equal(groups.get("محمد الشبة")?.[0].overdue, null);
});

test("WhatsApp group sales join uses customer sales and independent ledger balances", () => {
  const result = combineCustomerGroupSalesAndDebts({
    groupSales: [{ name: "محمد الشبة", amount: 300 }, { name: "فرعية", amount: 50 }],
    customerSales: [{ code: "C1", amount: 300 }, { code: "C2", amount: 50 }],
    directory: [{ code: "C1", name: "عميل 1", group: "محمد الشبة" },
      { code: "C2", name: "عميل 2", group: "فرعية" },
      { code: "C3", name: "عميل 3", group: "محمد الشبة" }],
    debts: [{ customerCode: "C1", name: "عميل 1", group: "محمد الشبة", currency: "LYD",
      balance: 900, overdue: 200 }],
    credits: [{ id: "C3|USD", name: "عميل 3", group: "محمد الشبة", currency: "USD", balance: 40 }],
    agingAvailable: true,
  });
  assert.equal(result.groups.find(group => group.name === "محمد الشبة")?.sales, 300);
  assert.equal(result.groups.find(group => group.name === "محمد الشبة")?.debts.find(row => row.currency === "LYD")?.balance, 900);
  assert.equal(result.groups.find(group => group.name === "محمد الشبة")?.debts.find(row => row.currency === "USD")?.credits, 40);
  assert.equal(result.customers.find(row => row.code === "C1")?.sales, 300);
  assert.equal(result.customers.find(row => row.code === "C1")?.balance, 900);
  assert.equal(result.customers.find(row => row.code === "C3")?.credits, 40);
});

test("WhatsApp group sales refuses incomplete customer mapping and keeps unknown aging null", () => {
  const input = { groupSales: [{ name: "السبعة", amount: 10 }],
    customerSales: [{ code: "C1", amount: 10 }],
    directory: [{ code: "C1", name: "عميل", group: "السبعة" }],
    debts: [{ customerCode: "C1", name: "عميل", group: "السبعة", currency: "LYD",
      balance: 100, overdue: null }], credits: [], agingAvailable: false };
  const result = combineCustomerGroupSalesAndDebts(input);
  assert.equal(result.groups[0].debts[0].overdue, null);
  assert.equal(result.customers[0].overdue, null);
  assert.throws(() => combineCustomerGroupSalesAndDebts({ ...input, groupSales: [{ name: "السبعة", amount: 12 }] }),
    /لا تطابق/);
  assert.throws(() => combineCustomerGroupSalesAndDebts({ ...input, directory: [] }), /دليل العملاء/);
});

test("PDF highlights stay bounded while Excel keeps every customer", () => {
  const customers = Array.from({ length: 100 }, (_, index) => ({ code: `C${index}`, name: `عميل ${index}`,
    group: "السبعة", sales: index, currency: "LYD", balance: 100 - index,
    overdue: null, credits: index === 50 ? 200 : 0 }));
  const report = { groups: [{ name: "السبعة", sales: 4950, debts: [] }], customers };
  const selected = customerGroupPdfHighlights(report);
  assert.equal(report.customers.length, 100);
  assert(selected.length <= 30);
  assert(selected.some(row => row.code === "C99"));
  assert(selected.some(row => row.code === "C0"));
  assert(selected.some(row => row.code === "C50"));
});

test("PDF customer detail never exceeds 30 rows across many groups", () => {
  const groups = Array.from({ length: 8 }, (_, index) => ({ name: `G${index}`, sales: 1000, debts: [] }));
  const customers = groups.flatMap(group => Array.from({ length: 30 }, (_, index) => ({
    code: `${group.name}-${index}`, name: `عميل ${index}`, group: group.name,
    sales: 100 - index, currency: "LYD", balance: index, overdue: null, credits: 0,
  })));
  const selected = customerGroupPdfHighlights({ groups, customers });
  assert.equal(selected.length, 30);
  assert.equal(new Set(selected.map(row => row.group)).size, 8);
  assert.equal(customers.length, 240);
});
