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
  "./rep-performance": load("src/lib/rep-performance.ts"),
  "./whatsapp-qr-runtime": {},
  "./qararah-exchange": { tripoliDate: () => "2026-12-27" },
  "./whatsapp-branch-dialogue-policy": load("src/lib/whatsapp-branch-dialogue-policy.ts"),
};
const { dailyDebtDate, dailyDebtReport, debtMessage } = load("src/lib/whatsapp-daily-debt.ts", mocks);

test("daily delivery opens at 9 a.m. in Tripoli and stops after fifteen minutes", () => {
  assert.equal(dailyDebtDate(new Date("2027-01-01T06:59:59Z")), null);
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:00:00Z")), "2027-01-01");
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:14:59Z")), "2027-01-01");
  assert.equal(dailyDebtDate(new Date("2027-01-01T07:15:00Z")), null);
});

test("rolls up group debts within each currency and shows missing branches separately", () => {
  const report = dailyDebtReport("2027-01-01", new Map([
    ["sabaa", { branch: "VIP", rows: [
      { group: "محمد الشبة", currency: "LYD", closingDebt: 1.125 },
      { group: "احمد ابوزقية", currency: "LYD", closingDebt: 4.125 },
      { group: "محمد الزطريني", currency: "USD", closingDebt: 32 },
    ] }],
    ["ain_zara", { branch: "عين زارا", rows: [
      { group: "الصديق الزنيتي", currency: "LYD", closingDebt: 18 },
      { group: "بيع", currency: "", closingDebt: 6 },
    ] }],
    ["holding", { branch: "FK", rows: [] }],
  ]));
  assert.deepEqual(report.formats, ["excel"]);
  assert.equal(report.excelDecimalAmounts, true);
  assert.deepEqual(report.rows.filter(row => row[2] === "LYD").map(row => row[3]), [18, 4.125, 1.125]);
  assert.ok(report.summary.includes("إجمالي الفروع المتاحة · 23.25 LYD"));
  assert.ok(report.summary.includes("إجمالي الفروع المتاحة · 32 USD"));
  assert.ok(report.summary.includes("التغطية 3 من 7 فروع."));
  assert.ok(report.summary.includes("FK · 0"));
  assert.ok(report.sections[0].rows.some(row => row[2] === null && row[3] === "غير متاح"));
  assert.deepEqual(report.sections[0].rows.filter(row => row[1] === "LYD").map(row => row[2]), [18, 5.25]);
  const text = debtMessage(report);
  assert.match(text, /18 · الصديق الزنيتي \(عين زارا\)\n4\.125 · احمد ابوزقية \(VIP\)\n1\.125 · محمد الشبة \(VIP\)/);
  assert.match(text, /مديونية مجموعات المندوبين · USD\*\n32 · محمد الزطريني \(VIP\)/);
  assert.match(text, /عين زارا · 6 عملة غير محددة/);
  assert.doesNotMatch(text, / · بيع \(/);
});

test("unapproved groups count toward balances without appearing in WhatsApp or Excel", () => {
  const report = dailyDebtReport("2027-01-01", new Map([
    ["holding", { branch: "FK", rows: [
      { group: "مديونية مصانع الشركة", currency: "LYD", closingDebt: 100 },
      { group: "محمد الشبة", currency: "LYD", closingDebt: 50 },
      { group: "زبائن جملة", currency: "LYD", closingDebt: 10 },
    ] }],
  ]));
  assert.deepEqual(report.rows, []);
  assert.deepEqual(report.sections[0].rows[0], ["FK", "LYD", 160, "متاح"]);
  assert.doesNotMatch(JSON.stringify(report), /مصانع الشركة|محمد الشبة|زبائن جملة/);
  assert.match(debtMessage(report), /إجمالي الفروع المتاحة · 160 LYD/);
  assert.match(debtMessage(report), /لا توجد مجموعات مندوبين معتمدة/);
});

test("Wadi shows only the seven additions and the existing rep with full ledger totals", () => {
  const names = [
    "مجموعة نبيل العلاقي", "مجموعة نجمي 2022", "مجموعة محمد سلامة", "مجموعة ربيع 2021",
    "مجموعة أحمد عبدالستار", "مجموعة عملاء سفيان", "مجموعة صلاح البوعيشى", "حسين المسلاتي",
    "مجموعة الخصومات", "مجموعة عمر بدر", "مديونية مصانع الشركة",
  ];
  const rows = names.map((group, i) => ({ group, currency: "LYD", closingDebt: 11 - i }));
  const report = dailyDebtReport("2027-01-01", new Map([
    ["wadi_al_rabee", { branch: "وادي الربيع", rows }],
    ["sabaa", { branch: "السبعة", rows }],
  ]));
  assert.deepEqual(report.rows.map(row => row[1]), [
    "نبيل العلاقي", "نجمي 2022", "محمد سلامة", "ربيع 2021", "أحمد عبدالستار", "سفيان", "صلاح البوعيشى", "حسين المسلاتي",
  ]);
  assert.ok(report.rows.every(row => row[0] === "وادي الربيع"));
  assert.ok(report.summary.includes("وادي الربيع · 66 LYD"));
  assert.match(debtMessage(report), /6 · سفيان \(وادي الربيع\)/);
  assert.doesNotMatch(debtMessage(report), /الخصومات|عمر بدر|مصانع الشركة/);
});

test("a dashboard test uses the approved holding number and the scheduled report format", async t => {
  const owner = { id: "allowed", phone: "+12025550123", name: "Test account" };
  const branchUser = { id: "branch", phone: "+12025550124", name: "Branch account" };
  const scheduled = [owner, branchUser].map(user => ({ user_id: user.id, phone: user.phone }));
  const expected = mocks["./whatsapp-branch-dialogue-policy"].branchOptions.length;
  const read = t.mock.fn(async id => ({ branch: id, rows: [{group:"محمد الشبة", currency:"LYD", closingDebt: 1.25}] }));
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
  assert.equal(read.mock.callCount(), expected);
  assert.deepEqual(result.document.rows, [["sabaa", "محمد الشبة", "LYD", 1.25]]);
  assert.match(result.text, /^\*اختبار/);
  assert.equal(result.text.split("\n").filter(line => line.startsWith("1.25 ·")).length, 1);
});
