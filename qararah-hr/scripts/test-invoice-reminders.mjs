import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import sharp from "sharp";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import { invoiceReminders, reminderBranches } from "../src/lib/invoice-reminders.ts";

const day = "2026-12-31";
function bill(days, n = days, customer = "C" + n) {
  return {
    name: "INV-" + n,
    customer,
    customer_name: "حساب " + customer,
    customer_group: "عادي",
    posting_date: new Date(Date.parse(day) - days * 86400000).toISOString().slice(0, 10),
    due_date: day,
    outstanding_amount: 250.5,
    party_account_currency: "LYD",
  };
}
const preview = (rows) => invoiceReminders("السبعة", day, rows);
test("exact posting milestones ignore payment dates, invoice due date and duplicates", () => {
  const rows = [0, 14, 15, 16, 29, 30, 31, 45, 60, 75, 90, 105, 120].map((n) => bill(n));
  const data = preview([...rows, bill(15)]);
  assert.equal(data.invoices, 8);
  assert.equal(data.customers, 8);
  assert.equal(data.managers.length, 1);
  assert.doesNotMatch(data.managers[0], /INV-(14|16|29|31)\b/);
  assert.match(data.managers[0], /105 يومًا[^]*INV-105/);
  assert.match(data.managers[0], /ارفع الحالة/);
});
test("no settled or credit invoices, no message on empty day, partial and mixed stages grouped by age", () => {
  assert.deepEqual(preview([0, -1].map((n, i) => ({ ...bill(30, i), outstanding_amount: n }))).managers, []);
  const r = preview([bill(15, 11, "A"), { ...bill(45, 12, "A"), outstanding_amount: 125.125 }, bill(16, 13, "A")]);
  assert.equal(r.customers, 1);
  assert.equal(r.invoices, 2);
  assert.match(r.managers[0], /125.125 د.ل/);
  assert.doesNotMatch(r.managers[0], /INV-13|إجمالي|375.625/);
  assert.equal(r.managers[0].match(/حساب A/g).length, 2);
  assert.match(r.managers[0], /كتابةً/);
});
test("10 customers per message, no minimum balance, missing dates not invented", () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ ...bill(15, i), outstanding_amount: 0.001 }));
  const r = preview([...rows, { ...bill(30), posting_date: "2026-02-31" }]);
  assert.deepEqual(
    r.managers.map((m) => m.match(/INV-/g).length),
    [10, 10, 1],
  );
  assert.equal(r.invalid, 1);
});
function load(name, mocks = {}) {
  const code = ts.transpileModule(readFileSync("src/lib/" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const out = {};
  new Function("exports", "require", code)(out, (id) => mocks[id] ?? {});
  return out;
}
test("one branch, ERPNext query only submitted open non-return invoices for that company", async () => {
  const { customerSource } = load("whatsapp-customer-source", {
    "./sales-command": { shift: () => bill(15).posting_date },
    "./erpnext-stock": {
      stockRequest: async (c, path, q) => {
        assert.equal(path, "/api/resource/Sales%20Invoice");
        assert.deepEqual(JSON.parse(q.filters), [
          ["company", "=", "GRF"],
          ["docstatus", "=", 1],
          ["posting_date", "<=", day],
          ["is_return", "=", 0],
          ["outstanding_amount", ">", 0],
          ["posting_date", "<=", bill(15).posting_date],
        ]);
        return { data: [] };
      },
    },
  });
  await customerSource({ company: "GRF" }, day).reminderBills();
});
test("eight managers' slots, disabled by default, scoped manager only and no repeat on second tick", async (t) => {
  const old = process.env;
  process.env = { ...old, WHATSAPP_INVOICE_REMINDERS: "false", WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true" };
  t.after(() => {
    process.env = old;
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day + "T10:15:00+02:00") });
  const { plan, localPlan } = load("whatsapp-manager-plan");
  assert.deepEqual(
    plan.slice(0, 8).map((s) => s[0]),
    reminderBranches.map((r) => r[0]),
  );
  let claimed = false;
  const sends = [];
  const db = {
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      async maybeSingle() {
        return { data: claimed };
      },
      insert() {
        claimed = true;
        return this;
      },
      async single() {
        return { data: { id: 1 } };
      },
      update() {
        return this;
      },
    }),
  };
  const { sendInvoiceBatch, reminderWindow } = load("whatsapp-invoice-schedule", {
    "./whatsapp-manager-plan": { plan, localPlan },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "./whatsapp-manager-schedule": { destination: async (_, slot) => ({ phone: slot[2] }) },
    "./preview-invoice-reminders": { previewInvoices: async () => preview([bill(15)]) },
    "./invoice-summary-image":{invoiceImage:async summary => Buffer.from(String(summary.invoices))},
    "./whatsapp-qr-runtime": { sendManagerPreview: async (phone,caption,image) => {assert.equal(image.toString(),"1");sends.push(phone);} },
  });
  assert.equal(reminderWindow(new Date(day + "T12:00+02:00")), undefined);
  await sendInvoiceBatch();
  assert.deepEqual(sends, []);
  process.env.WHATSAPP_INVOICE_REMINDERS = "true";
  await sendInvoiceBatch();
  await sendInvoiceBatch();
  assert.deepEqual(sends, ["sabaa"]);
});
test("Tameer per-click test rechecks the registered manager, content and unique reservation", async t => {
  const old = process.env;
  process.env = { ...old, WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true" };
  t.after(() => { process.env = old; });
  const sends = [];
  let match = false; const claims=new Set(); const click=randomUUID();
  const db = { from: () => ({
    insert(row) { this.key=row.message_id;return this; }, select() { return this; },
    single() {
      if (claims.has(this.key)) return { error: { code: "23505" } };
      claims.add(this.key);
      return { data: { id: 1 } };
    },
    update() { return this; }, eq() { return {}; },
  }) };
  const { testTameer } = load("tameer-invoice-test", {
    "node:crypto": { createHash: () => ({ update: () => ({
      digest: () => match ? "fee50bd6ef3fc7a0cbeb31a9f23167a05e82723c874ce2cb6980ce9265113d38" : "wrong",
    }) }) },
    "./whatsapp-manager-plan": { plan: [["combined"], ["tameer"]], localPlan: () => ({ day }) },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "./whatsapp-manager-schedule": { destination: async (_, slot) => ({ phone: slot[0] }) },
    "./preview-invoice-reminders": { previewInvoices: async (id, exact) => ({ today: day, summaries:["sample"], managers: [exact ? id : "all", "other"] }) },
    "./invoice-summary-image":{invoiceImage:async summary => Buffer.from(summary)},
    "./whatsapp-qr-runtime": { sendManagerPreview: async (phone, text,image) => {assert.equal(image.toString(),"sample");sends.push([phone, text]);} },
  });
  assert.ok(await testTameer("tameer",click));
  match = true;
  assert.ok(await testTameer("changed",click));
  assert.equal(claims.size, 0);
  assert.equal(await testTameer("tameer",click), null);
  assert.ok(await testTameer("tameer",click));
  assert.deepEqual(sends, [["tameer", "اختبار ببيانات حقيقية · عينة للمراجعة فقط\ntameer"]]);
  assert.equal(await testTameer("tameer",randomUUID()),null);
  assert.equal(sends.length,2);
  assert.ok(await testTameer("tameer",""));
  assert.equal(sends.length,2);
});
test("Tameer sample covers today's exact 15, 30 and 45 day invoices only", () => {
  const rows = [14, 15, 16, 29, 30, 31, 44, 45, 46, 60, 75, 90].map(n => bill(n));
  rows.push(...Array.from({length: 12}, (_, i) => bill(45, 100+i)));
  rows.push({...bill(30, 222), outstanding_amount: 0});
  const data = invoiceReminders("التعمير", day, rows, true);
  assert.equal(data.invoices, 15);
  assert.equal(data.customers, 15);
  for (const age of [15, 30, 45]) assert.ok(data.managers[0].includes("INV-" + age + "\u2069"));
  assert.doesNotMatch(data.managers.join(" "), /INV-(14|16|29|31|44|46|60|75|90|222)\b/);
  assert.equal(invoiceReminders("التعمير", day, [bill(60)], true).managers.length, 0);
  assert.equal(invoiceReminders("التعمير", day, [bill(60)]).invoices, 1);
});
test("one action per age, one name per client within each age and separate invoice lines", () => {
  const [m] = preview([bill(15), bill(45, 1, "A"), bill(45, 2, "A"), bill(30), bill(45, 3)]).managers;
  assert.match(m, /🔴 \*45 يومًا[^]*🟠 \*30 يومًا[^]*🟢 \*15 يومًا/);
  assert.equal(m.match(/👤 \*حساب A\*/g).length, 1);
  assert.equal(m.match(/📞/g).length, 3);
  assert.equal(m.match(/💰 المتبقي على الفاتورة 250\.5 د\.ل\n📄 \u2066INV-\d+\u2069/g).length, 5);
});
test("long lists preserve amounts and headings on every continuation", () => {
  const { managers } = preview(Array.from({length: 130}, (_, i) => bill(30, i, "A")));
  assert.ok(managers.length > 1);
  assert.ok(managers.every(m => m.length <= 3800 && m.includes("🟠") && m.includes("حساب A")));
  assert.equal(new Set(managers.join("").match(/INV-\d+/g)).size, 130);
});
test("page totals count distinct customers, separate currencies and never include another page", () => {
 const result=preview([bill(45,1,"a"),bill(45,2,"a"),{...bill(30,3,"a"),party_account_currency:"USD"},...Array.from({length:10},(_,i)=>bill(15,100+i))]);
 const [first,last]=result.summaries;
 assert.equal(first.customers,10);
 assert.equal(first.invoices,12);
 assert.deepEqual(first.balances,[{unit:"LYD",value:2755.5},{unit:"USD",value:250.5}]);
 assert.deepEqual(first.rows.map(r=>[r.age,r.customers,r.invoices]),[[45,1,2],[30,1,1],[15,9,9]]);
 assert.equal(last.invoices,1);
 const long=preview(Array.from({length:130},(_,i)=>bill(45,i,"A")));
 assert.deepEqual(long.summaries.map(s=>s.invoices),long.managers.map(m=>m.match(/INV-/g).length));
});
test("approved Tameer sample renders one real PNG for its 12 invoices", async () => {
 const rows=[382,4374,350,1197,3039,2207,7058,130,320,2558,3765,165520].map((v,i)=>({
  ...bill(i<9?45:i===11?15:30,i,"c"+(i===5?4:i===9?1:i)),outstanding_amount:v,
 }));
 const [summary]=invoiceReminders("التعمير",day,rows,true).summaries;
 assert.equal(summary.customers,10);
 assert.equal(summary.invoices,12);
 assert.equal(summary.balances[0].value,190900);
 assert.deepEqual(summary.rows.map(r=>r.balances[0].value),[19057,6323,165520]);
 const {invoiceImage}=load("invoice-summary-image",{
   "node:path":{join},sharp:{default:sharp},"./whatsapp-report-queue":{serializeReport:fn=>fn()},
 });
 const png=await invoiceImage(summary);
 const {width,height,format}=await sharp(png).metadata();
 assert.deepEqual([width,height,format],[1080,1030,"png"]);
 if(process.env.SAVE_INVOICE_SAMPLE) await sharp(png).toFile(process.env.SAVE_INVOICE_SAMPLE);
});
test("branch ledger total is shown once by code across ages without changing reminder totals", async () => {
  const config = { id: "tameer", key: "test", secret: "test", company: "T", url: "https://test.garrara.ly" };
  const sales = { branchConnections: async () => [config] };
  const { fetchDebts } = load("erpnext-debts", { "./erpnext-sales": sales });
  const { invoiceReminders, reminderBranches } = await import("../src/lib/invoice-reminders.ts");
  let calls = 0;
  const { previewInvoices } = load("preview-invoice-reminders", {
    "./erpnext-sales": sales,
    "./erpnext-debts": { fetchDebts },
    "./manager-debt-read": { debtReader: () => async (url) => {
      calls++;
      assert.equal(url.searchParams.get("report_name"), "Garrara Customer Ledger Summary");
      assert.deepEqual(JSON.parse(url.searchParams.get("filters")), {company:"T",from_date:"2026-01-01",to_date:day});
      const result = [
        {party:"A",account_currency:"LYD",closing_balance:99,closing_balance_in_account_currency:5487.125},
        {party:"A",account_currency:"USD",closing_balance:40},
        {party:"B",account_currency:"LYD",closing_balance:0},
        {party:"C",account_currency:"LYD",closing_balance:-300},
        {party:"Z",account_currency:"LYD",closing_balance:9999},
      ];
      return {ok:true,json:async()=>({message:{result}})};
    }},
    "./command-debt": {category: () => "customers"},
    "./whatsapp-top-debts": {customerLabel:n=>n},
    "./qararah-exchange": { tripoliDate:()=>day },
    "./whatsapp-customer-source": {customerSource:()=>({reminderBills:async()=>[
      bill(45,1,"A"),bill(30,2,"A"),bill(15,3,"B"),bill(15,4,"C"),bill(15,5,"D"),bill(16,6,"A")
    ].map(row=>({...row,customer_name:"نفس الاسم"}))})},
    "./invoice-reminders": {invoiceReminders,reminderBranches},
    "./whatsapp-report-queue": {serializeReport:fn=>fn()},
  });
  const r=await previewInvoices("tameer",true);
  assert.equal(calls,1);
  const message=r.managers[0];
  assert.equal(message.match(/إجمالي دين الزبون بالفرع/g).length,4);
  assert.equal(message.match(/5,487\.125 د\.ل · 40 USD/g).length,1);
  assert.equal(message.match(/بالفرع 0 د\.ل/g).length,2);
  assert.match(message,/بالفرع غير متاح/);
  assert.doesNotMatch(message,/INV-6|9,999/);
  assert.equal(r.summaries[0].balances[0].value,1252.5);
});
