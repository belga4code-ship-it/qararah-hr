import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as branches from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as sales from "../src/lib/sales-command.ts";
import * as reps from "../src/lib/rep-performance.ts";

function compile(name, mocks) {
  const { outputText } = ts.transpileModule(readFileSync("src/lib/" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", outputText)(mod, mod.exports, (key) => mocks[key]);
  return mod.exports;
}
const base = { "@/lib/whatsapp-branch-dialogue-policy": branches };
const input = compile("whatsapp-center-input", base);
function setup() {
  const sessions = new Map(),
    calls = [];
  const commands = ["sales_center", "reps_center"].flatMap((report_key) =>
    branches.branchOptions.map(({ id }) => ({
      report_key,
      branch_id: id,
      phrase: report_key + " " + id,
      enabled: true,
    })),
  );
  const user = {
    branch_id: "holding",
    enabled: true,
    name: "مدير",
    allowed_commands: commands.map((c) => c.phrase),
  };
  const favorites = [];
  const db = {
    from: (table) =>
      table === "whatsapp_report_commands"?{select:()=>({eq:()=>({data:commands})})}:
      table === "whatsapp_favorites"
        ? {
            insert: async (row) => {
              favorites.push(structuredClone(row));
              return {};
            },
            delete: () => ({
              eq: (_, phone) => ({
                eq: (_, slot) => {
                  const i = favorites.findIndex((row) => row.slot === slot && row.phone === phone);
                  if (i >= 0) favorites.splice(i, 1);
                  return {};
                },
              }),
            }),
            select: () => ({
              eq: (_, phone) => ({
                order: () => ({ data: structuredClone(favorites.filter((row) => row.phone === phone)) }),
              }),
            }),
          }
        : table === "whatsapp_report_users"
          ? { select: () => ({ eq: () => ({ maybeSingle: () => ({ data: user }) }) }) }
          : {
              upsert: async (row) => {
                sessions.set(row.phone, structuredClone(row));
                return {};
              },
              delete: () => ({ eq: (_, phone) => sessions.delete(phone) }),
              select: () => ({
                eq: (_, phone) => ({
                  gt: (_, now) => ({
                    maybeSingle: async () => {
                      const row = sessions.get(phone);
                      return { data: row?.expires_at > now ? structuredClone(row) : null };
                    },
                  }),
                }),
              }),
            },
  };
  const run = async (...args) => {
    calls.push(args);
    return {
      summary: ["ملخص"],
      source: "ERPNext",
      columns: ["الفرع", "العملة", "صافي المبيعات", "المقبوضات"],
      rows: [["فرع", "LYD", 1234, 0]],
    };
  };
  const api = compile("whatsapp-centers", {
    ...base,
    "@/lib/whatsapp-branch-health": {
      ...compile("whatsapp-branch-health",{"./whatsapp-report-policy":policy,"./whatsapp-branch-dialogue-policy":branches}),
      checkBranches:async (scope,mode)=>{calls.push([Array.from(scope.keys()),mode]);return [];},
    },
    "@/lib/whatsapp-owner": compile("whatsapp-owner", {}),
    "@/lib/whatsapp-sales-view": compile("whatsapp-sales-view", {}),
    "@/lib/whatsapp-menu": compile("whatsapp-menu", { "@/lib/whatsapp-report-policy": policy }),
    "@/lib/whatsapp-favorites": compile("whatsapp-favorites", {
      "@/lib/supabase/admin": { createAdminClient: () => db },
    }),
    "@/lib/whatsapp-executive": { executive: run },
    "@/lib/whatsapp-center-input": input,
    "@/lib/whatsapp-report-policy": policy,
    "@/lib/sales-command": sales,
    "@/lib/rep-performance": reps,
    "@/lib/whatsapp-branch-dialogue-store": { cancelBranchDialogue: async () => {} },
    "@/lib/qararah-exchange": { tripoliDate: () => "2026-01-18" },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-owner-finance": {ownerFinance: async (access,mode)=>JSON.stringify({access,mode})},
    "@/lib/whatsapp-period-report": {periodReport:async(ids,mode,today)=>({
      ...await run(ids,mode,today),title:mode,period:today,summary:[mode,"1,234 دينار","0 دينار"]
    })},
    "@/lib/whatsapp-center-sales": { centerSales: run },
    "@/lib/whatsapp-center-reps": { centerReps: run },
  });
  const send = (text, phone = "a", save = true) =>
    api.handleCenter(phone, text, user, commands, save, () => {});
  return { send, user, sessions, calls, favorites, commands };
}
test("menu, region, custom dates, file formats and revocation", async () => {
  const { send, user, calls } = setup();
  assert.equal(await send("1"), null);
  assert.match((await send("السلام عليكم")).text, /المبيعات/);
  assert.match((await send("٢")).text, /المبيعات/);
  assert.match((await send("١")).text, /طرابلس/);
  assert.match((await send("11")).text, /مخصصة/);
  await send("7");
  await send("2025-02-30 2026-01-15");
  assert.equal(calls.length, 0);
  assert.match((await send("2025-12-01 2026-01-15")).text, /ملخص/);
  assert.deepEqual(calls[0], [["sabaa", "wadi_al_rabee", "ain_zara"], "2025-12-01", "2026-01-15"]);
  assert.deepEqual((await send("PDF")).document.formats, ["pdf"]);
  assert.equal((await send("Excel")).document.retryPermissions.length, 3);
  user.allowed_commands = user.allowed_commands.filter((p) => p !== "sales_center sabaa");
  assert.match((await send("PDF")).text, /صلاحية/);
  assert.equal(calls.length, 3);
});
test("single branch, monthly rep ranking, details, return and exit", async () => {
  const { send, user, calls } = setup();
  user.branch_id = "sabaa";
  await send("أداء المندوبين");
  await send("2");
  await send("6");
  assert.deepEqual(calls[0], [["sabaa"], "2025-12-01", "2025-12-31", "fresh", undefined]);
  await send("مندوب ٢");
  assert.equal(calls[1].at(-1), 2);
  await send("رجوع");
  assert.equal(calls[2].at(-1), undefined);
  assert.match((await send("رجوع")).text, /التحصيل/);
  await send("خروج");
  assert.equal(await send("1"), null);
});
test("scope isolation, preview, expiry and dialect shortcuts", async () => {
  const { send, user, sessions, calls } = setup();
  user.allowed_commands = ["sales_center sabaa"];
  assert.doesNotMatch((await send("القائمة", "a", false)).text, /المندوبين/);
  assert.equal(sessions.size, 0);
  await send("شن بعنا الشهر اللي فات؟");
  assert.deepEqual(calls[0], [["sabaa"], "2025-12-01", "2025-12-31"]);
  assert.equal((await send("pdf", "b")).document, undefined);
  sessions.get("a").expires_at = "2000";
  assert.equal((await send("pdf")).document, undefined);
  assert.equal(calls.length, 1);
  assert.equal(input.legacyRequests.get(input.centerInput("شن بعنا اليوم؟")), "4");
  assert.equal(input.isCenterInput("أداء المندوبين"), true);
  assert.equal(input.isCenterInput("رسالة عادية"), false);
});
test("executive scope, greeting consent and PDF retry permissions", async () => {
  const { user, calls, send } = setup();
  await send("السلام عليكم");
  assert.equal(calls.length, 0);
  user.greet_summary = true;
  await send("السلام عليكم");
  assert.equal(calls.length, 1);
  await send("1");
  assert.equal(calls[1][0].length, 7);
  assert.equal(calls[1][1].length, 7);
  assert.equal((await send("٥٥")).document.retryPermissions.length, 14);
  user.allowed_commands = user.allowed_commands.filter((p) => p.startsWith("sales_center"));
  await send("22");
  assert.deepEqual(calls.at(-1)[1], []);
});
test("favorites keep relative dates and recheck grants, support delete and isolation", async () => {
  const { user, calls, send, favorites } = setup();
  user.branch_id = "gr";
  await send("مركز المبيعات");
  await send("1");
  await send("33");
  await send("33");
  assert.equal(favorites.length, 1);
  assert.equal(favorites[0].state.preset, "1");
  assert.equal(favorites[0].state.range, undefined);
  assert.doesNotMatch((await send("المفضلة", "b")).text, /الجي آر/);
  await send("00");
  await send("10");
  await send("1");
  assert.deepEqual(calls[1], [["gr"], "2026-01-18", "2026-01-18"]);
  user.allowed_commands = [];
  assert.match((await send("المفضلة")).text, /غير متاح/);
  await send("1");
  assert.equal(calls.length, 2);
  await send("حذف ١");
  assert.equal(favorites.length, 0);
});
test("legacy menu checks current permissions and clears numeric context", async () => {
  const { user, commands, send, sessions } = setup();
  for (const report_key of ["stock", "stagnant_stock"]) {
    commands.push({ phrase: report_key, report_key, branch_id: "gr", enabled: true });
    user.allowed_commands.push(report_key);
  }
  await send("00");
  assert.match((await send("5")).text, /الراكدة/);
  assert.equal((await send("2")).legacy, "6");
  assert.equal(sessions.size, 0);
});
test("reuses branch and calendar month across sales and rep centers, supports shortcuts", async () => {
  const { calls, send } = setup();
  await send("مركز المبيعات");
  await send("2");
  await send("4");
  assert.match((await send("00")).text, /المبيعات/);
  assert.match((await send("3")).text, /التحصيل/);
  await send("3");
  assert.deepEqual(calls.at(-1), [["gr"], "2026-01-01", "2026-01-18", "collections", undefined]);
  assert.deepEqual((await send("44")).document.formats, ["excel"]);
  assert.match((await send("77")).text, /الشهر الحالي/);
  assert.match((await send("88")).text, /طرابلس/);
  assert.match((await send("99")).text, /قرارة/);
});

test("back returns to the parent category and restricted sales views use correct columns", async () => {
  const { send } = setup();
  await send("00");
  await send("2");
  await send("1");
  assert.match((await send("99")).text, /المرتجعات/);
  const { salesView, branchBars } = compile("whatsapp-sales-view", {});
  const report = {
    columns: ["الفرع", "العملة", "المقبوضات", "قيمة المرتجعات"],
    rows: [["س", "LYD", 0, null]],
    sections: [{ columns: ["الفرع", "العملة", "الصنف", "صافي المبيعات"], rows: [["س", "LYD", "رخام", 15]] }],
  };
  assert.match(salesView("items").describe(report).join(" "), /رخام/);
  assert.match(salesView("receipts").describe(report)[0], /0 LYD/);
  assert.match(salesView("returns").describe(report)[0], /غير متاح/);
  assert.deepEqual(branchBars(report), []);
  report.chart = [
    { label: "A", value: 2 },
    { label: "B", value: 1 },
  ];
  assert.match(branchBars(report)[2], /▰▰▰▰▱▱▱▱/);
});

test("owner greeting, single word, image and numeric choices use current branch grants", async () => {
  const { user, calls, send, sessions } = setup();
  user.owner_mode = true;
  user.greet_summary = true;
  user.allowed_commands = ["sales_center gr", "reps_center gr"];
  const result = await send("السلام عليكم");
  assert.match(result.text, /1,234 دينار/);
  assert.match(result.text, /0 دينار/);
  assert.ok(result.imageReport);
  assert.equal(sessions.get("a").state.imageReport, undefined);
  assert.deepEqual(calls[0], [["gr"], "month", "2026-01-18"]);
  assert.match((await send("٢")).text, /week/);
  await send("الشهر");
  assert.equal(calls.at(-1)[1], "month");
  await send("صورة");
  assert.equal(calls.at(-1)[1], "month");
  await send("أمس");
  assert.equal(calls.at(-1)[2], "2026-01-17");
  await send("٦");
  assert.deepEqual(calls.at(-1), [["gr"], "2026-01-01", "2026-01-18", "sales", undefined]);
  await send("00");
  assert.match((await send("7")).text, /ملخص اليوم/);
  assert.match((await send("2")).text, /أبرز الأصناف/);
  await send("00");
  user.allowed_commands = [];
  assert.equal((await send("صورة")).imageReport, undefined);
  assert.equal(calls.length, 6);
});

test("simplified display uses only the tester's current commands and can be revoked", async () => {
  const { user, send, calls } = setup();
  Object.assign(user, { enabled: true, owner_mode: false, simplified_reports: true, greet_summary: true,
    branch_id: "holding", allowed_commands: ["sales_center gr"] });
  const reply = await send("السلام عليكم");
  assert.ok(reply.imageReport);
  assert.ok(reply.quickMenu);
  assert.match((await send("الوضع المالي")).text,/صلاحية/);
  assert.match((await send("شن يحتاج متابعة")).text,/صلاحية/);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0][0], ["gr"]);
  assert.match((await send("الديون")).text, /صلاحية/);
  assert.ok((await send("صورة")).imageReport);
  user.simplified_reports = false;
  assert.equal(await send("صورة"), null);
  assert.equal(user.owner_mode, false);
});

test("owner pages never elevate normal users and never expose report in preview", async () => {
  const { user, send, calls } = setup();
  assert.equal(await send("صورة"), null);
  user.owner_mode = true;
  user.branch_id = "gr";
  assert.equal(await send("اليوم"), null);
  assert.equal(calls.length, 0);
  user.branch_id = "holding";
  assert.equal((await send("المبيعات", "a", false)).imageReport, undefined);
  await send("00");
  user.owner_mode = false;
  assert.match((await send("1")).text, /الجلسة/);
  assert.equal(calls.length, 1);
});

test("owner summary keeps partial branch totals, zero receipts and currencies distinct", () => {
  const { ownerSummary } = compile("whatsapp-owner", {});
  const text = ownerSummary(
    {
      columns: ["الفرع", "العملة", "صافي المبيعات", "المقبوضات"],
      rows: [
        ["A", "LYD", 500, 0],
        ["B", "USD", 1, null],
        ["C", "LYD", null, null],
        ["D", null, 78, 1],
      ],
    },
    "today",
  );
  assert.match(text, /500 دينار/);
  assert.match(text, /1 USD/);
  assert.match(text, /غير متاح/);
  assert.match(text, /1 من 2/);
  assert.doesNotMatch(text, /501|579/);
});

test("owner words open the matching period and financial reports still require explicit permission", async () => {
  const { user, commands, send, calls } = setup();
  user.owner_mode = true;
  await send("شن بعنا اليوم؟");
  assert.equal(calls.at(-1)[1], "2026-01-18");
  await send("مبيعات أمس");
  assert.equal(calls.at(-1)[1], "2026-01-17");
  assert.match((await send("الديون")).text, /صلاحية/);
  for (const report_key of ["receivables", "customer_group_profit"]) {
    commands.push({ enabled: true, report_key, branch_id: "gr", phrase: report_key });
    user.allowed_commands.push(report_key);
  }
  await send("00");
  assert.deepEqual(JSON.parse((await send("3")).text.split("\n")[0]).access.receivables, ["gr"]);
  assert.equal((await send("الديون")).legacy, "2");
  assert.equal((await send("الأرباح")).legacy, "9");
});

test("owner quick replies paginate, omit revoked permissions and keep the number menu",async()=>{
  const {user,send}=setup();
  user.owner_mode=true;
  const open=await send("00");
  assert.match(open.text,/أداء الشهر/);
  assert.equal(open.quickMenu.buttons.length,3);
  const {ownerButtonCommand}=compile("whatsapp-owner",{});
  const click=async (menu,n)=>send(ownerButtonCommand(menu.quickMenu.buttons[n].id));
  const monthly=await click(open,0);
  const periods=await click(monthly,2);
  assert.match((await click(periods,0)).text,/six/);
  assert.match((await click(periods,1)).text,/year/);
  assert.match((await click(await click(periods,2),0)).text,/lastWeek/);
  assert.match((await click(await click(open,2),0)).text,/attention/);
  assert.equal((await send("الفروع والمندوبين")).quickMenu.buttons.length,3);
  assert.ok((await send("المبيعات")).quickMenu);
  user.owner_mode=false;
  assert.equal((await send("00")).quickMenu,undefined);
});

test("health buttons check role and current branch every time",async()=>{
  const {send,user,calls,commands}=setup();
  assert.match((await send("فحص الفروع")).text,/صلاحية/);
  user.owner_mode=true;
  const controls=compile("whatsapp-owner",{});
  const open=await send("المتابعة والإدارة");
  const reply=await send(controls.ownerButtonCommand(open.quickMenu.buttons[2].id));
  assert.equal(reply.reportKey,"branch_health");
  assert.equal(calls[0][0].length,7);
  assert.match((await send("تفاصيل الاتصال")).text,/صلاحية/);
  user.owner_mode=false;
  user.branch_id="gr";
  commands.push({enabled:true,branch_id:"gr",phrase:"manager",report_key:"branch_manager"});
  user.allowed_commands.push("manager");
  await send("آخر حركة");
  assert.deepEqual(calls.at(-1),[["gr"],"activity"]);
  commands.at(-1).enabled=false;
  assert.match((await send("فحص شامل")).text,/صلاحية/);
  assert.equal(calls.length,2);
});

test("debt menu 4 then 3 lists only authorized branches and rechecks grants", async () => {
  const { user, commands, send } = setup();
  user.id = "manager";
  for (const id of ["sabaa", "enbaak"]) {
    const phrase = "تحصيل " + id;
    commands.push({phrase, branch_id:id, report_key:"customer_group_collections", enabled:true});
    if (id === "sabaa") user.allowed_commands.push(phrase);
  }
  await send("00");
  const section = await send("4");
  assert.match(section.text, /3\. مديونية الزبائن الفعلية/);
  assert.match(section.text, /4\. مقبوضات العملاء/);
  const selection = await send("3");
  assert.match(selection.text, /7\. السبعة/);
  assert.doesNotMatch(selection.text, /انباك/);
  assert.match((await send("99")).text, /3\. مديونية الزبائن/);
  await send("3");
  assert.match((await send("٧")).text, /الحد الأدنى/);
  assert.deepEqual((await send("٣")).actual, {branch:"sabaa",minimum:5000});
  assert.deepEqual((await send("حد ٢٥٠٠")).actual, {branch:"sabaa",minimum:2500});
  user.allowed_commands = [];
  assert.equal((await send("7")).legacy, undefined);
});

test("debt rank uses the original order and cannot survive permission removal", async () => {
  const {user,commands,sessions,send}=setup();
  user.id="manager";
  const phrase="تحصيل مجموعات العملاء السبعة";
  commands.push({phrase,branch_id:"sabaa",enabled:true,report_key:"customer_group_collections"});
  user.allowed_commands.push(phrase);
  const debt={userId:user.id,branch:"sabaa",phrase,asOf:"2026-05-01",replies:["one","two","three"]};
  sessions.set("a",{state:{step:"debtRank",debt},expires_at:new Date(Date.now()+900000).toISOString()});
  assert.deepEqual((await send("PDF")).debtPdf,{branch:"sabaa",asOf:"2026-05-01"});
  assert.equal((await send("٣")).text,"three");
  assert.equal((await send("1")).text,"one");
  assert.match((await send("4")).text,/اختر/);
  user.allowed_commands=[];
  assert.match((await send("pdf")).text,/صلاحية/);
  assert.equal(sessions.size,0);
  sessions.set("a",{state:{step:"debtRank",debt},expires_at:new Date(Date.now()+900000).toISOString()});
  assert.match((await send("3")).text,/صلاحية/);
  assert.equal(sessions.size,0);
});
