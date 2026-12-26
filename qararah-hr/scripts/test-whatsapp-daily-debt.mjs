import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
function load(file, mocks = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions });
  const exported = {};
  new Function("exports", "require", outputText)(exported, name => {
    assert.ok(Object.hasOwn(mocks, name), name);
    return mocks[name];
  });
  return exported;
}

const { dailyDebtDate, dailyDebtReport } = load("src/lib/whatsapp-daily-debt.ts", {
  "server-only": {},
  "@/lib/supabase/admin": {},
  "./erpnext-group-collections": {},
  "./whatsapp-qr-runtime": {},
  "./whatsapp-branch-dialogue-policy": load("src/lib/whatsapp-branch-dialogue-policy.ts"),
});

test("daily delivery opens at 9 a.m. in Tripoli and stops after fifteen minutes", () => {
  assert.equal(dailyDebtDate(new Date("2027-01-01T06:59:59Z")), null);
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:00:00Z")), "2027-01-01");
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:14:59Z")), "2027-01-01");
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:15:00Z")), null);
});

test("rolls up group debts within each currency and shows missing branches separately", () => {
  const report = dailyDebtReport("2027-01-01", new Map([
    ["holding", { branch: "FK", rows: [
      { group: "أ", currency: "LYD", closingDebt: 4.125 },
      { group: "ب", currency: "LYD", closingDebt: 1.125 },
      { group: "أ", currency: "USD", closingDebt: 32 },
    ] }],
    ["gr", { branch: "GR", rows: [
      { group: "أ", currency: "LYD", closingDebt: 18 },
      { group: "بيع", currency: "", closingDebt: 6 },
    ] }],
    ["sabaa", { branch: "VIP", rows: [] }],
  ]));
  assert.deepEqual(report.formats, ["excel"]);
  assert.equal(report.excelDecimalAmounts, true);
  assert.deepEqual(report.rows[0], ["FK", "أ", "LYD", 4.125]);
  assert.ok(report.summary.includes("إجمالي الفروع المتاحة · 23.25 LYD"));
  assert.ok(report.summary.includes("إجمالي الفروع المتاحة · 32 USD"));
  assert.ok(report.summary.includes("التغطية 3 من 7 فروع."));
  assert.ok(report.summary.includes("VIP · 0"));
  assert.ok(report.sections[0].rows.some(row => row[2] === null && row[3] === "غير متاح"));
});
