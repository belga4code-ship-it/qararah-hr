import assert from "node:assert/strict";
import { test } from "node:test";
import { rankCustomerGroupSales, summarizeCustomerGroupDebts } from "../src/lib/customer-group-sales.ts";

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
