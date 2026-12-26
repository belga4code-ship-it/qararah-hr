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

const mocks = {
  "server-only": {},
  "@/lib/supabase/admin": {},
  "./erpnext-group-collections": {},
  "./whatsapp-qr-runtime": {},
  "./qararah-exchange": { tripoliDate: () => "2026-12-27" },
  "./whatsapp-branch-dialogue-policy": load("src/lib/whatsapp-branch-dialogue-policy.ts"),
};
const { dailyDebtDate, dailyDebtReport } = load("src/lib/whatsapp-daily-debt.ts", mocks);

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

test("a dashboard test uses the approved holding number and the scheduled report format", async t => {
  const owner = { id: "allowed", phone: "+12025550123", name: "Test account" };
  const branchUser = { id: "branch", phone: "+12025550124", name: "Branch account" };
  const scheduled = [owner, branchUser].map(user => ({ user_id: user.id, phone: user.phone }));
  const expected = mocks["./whatsapp-branch-dialogue-policy"].branchOptions.length;
  const read = t.mock.fn(async id => ({ branch: id, rows: [{group:"أ", currency:"LYD", closingDebt: 1.25}] }));
  const db = {
    from(table) {
      const filters = {};
      const query = {
        select: () => query,
        eq: (field, value) => { filters[field] = value; return query; },
        in: () => query,
        lte: () => query,
        maybeSingle: async () => ({ data: filters.id === owner.id ? owner : null }),
        then: resolve => resolve({ data: table === "whatsapp_daily_debt_recipients" ? scheduled : [owner, branchUser] }),
      };
      return query;
    },
  };
  const before = process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED;
  process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = "true";
  t.after(() => {
    if (before === undefined) delete process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED;
    else process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = before;
  });
  const { previewDailyDebt } = load("src/lib/whatsapp-daily-debt.ts", {
    ...mocks,
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "./erpnext-group-collections": { fetchCustomerGroupCollections: read },
  });
  assert.equal(await previewDailyDebt("+12025550125"), null);
  assert.equal(await previewDailyDebt(branchUser.phone), null);
  assert.equal(read.mock.callCount(), 0);
  const result = await previewDailyDebt(owner.phone);
  assert.equal(result.status, "success");
  assert.deepEqual(result.document.formats, ["excel"]);
  assert.equal(result.document.rows.length, expected);
  assert.match(result.text, /^\*اختبار/);
});
