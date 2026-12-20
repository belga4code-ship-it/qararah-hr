import assert from "node:assert/strict";
import { test } from "node:test";
import { rankCustomerGroupSales } from "../src/lib/customer-group-sales.ts";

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
