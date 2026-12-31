import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import * as details from "../src/lib/command-details.ts";
import * as queue from "../src/lib/whatsapp-report-queue.ts";
function load(file, mocks = {}) {
  const code = ts.transpileModule(readFileSync("src/lib/whatsapp-" + file + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const out = {};
  new Function("exports", "require", code)(out, (id) => mocks[id] ?? {});
  return out;
}
const logic = load("manager-plan", { "./command-details": details, "./whatsapp-top-debts": load("top-debts") });
const { plan, combined, localPlan, snapshot, managerReport } = logic;
const day = "2026-12-31";
const date = (t) => new Date(day + "T" + t + ":00+02:00");
const source = (values) => ({
  currency: "LYD",
  warnings: [],
  total: values.reduce((n, v) => n + v, 0),
  rows: values.map((value) => ({
    value,
    cells: ["عميل 0911234567", "المجموعة", 0, value, 0, value, "ترتفع", null, null, null, null, null],
  })),
});
test("Tripoli slots, eight scopes and no FK", () => {
  assert.deepEqual(
    plan.map((x) => x[0]),
    ["gr", "sabaa", "ain_zara", "enbaak", "wadi_al_rabee", "misrata_cut", "misrata_cut_new", "tameer", "combined"],
  );
  assert.deepEqual(
    plan.map((x) => x[2]),
    ["gr", "sabaa", "ain_zara", "enbaak", "wadi_al_rabee", "gr", "gr", "tameer", "tameer"],
  );
  ["06:59", "07:00", "07:15", "07:30", "07:45", "08:00", "08:15", "08:30", "08:45", "09:30"].forEach((t, i) =>
    assert.equal(localPlan(date(t)).due.length, i),
  );
  assert.equal(localPlan(date("09:29")).due.length, 8);
  assert.equal(localPlan(date("12:00")).due.length, 9);
  assert.equal(localPlan(date("22:00")).due.length, 0);
  assert.equal(localPlan(new Date("2027-01-01T12:00:00+02:00")).due.length, 0);
  assert.deepEqual(localPlan(new Date("2027-01-01T07:00:00+02:00")).due, ["gr"]);
});
test("full balance before threshold, 20/100 after threshold, totals from all eight same-day snapshots only", () => {
  const data = source([9999, 10000, 10001]);
  const parts = plan.slice(0, 8).map((slot) => snapshot(slot, day, data));
  const result = combined(day, parts);
  assert.equal(result.total, 240000);
  assert.equal(result.rows.length, 16);
  assert.equal(result.rows[0][6], 10001);
  assert.throws(() => combined(day, parts.slice(1)));
  assert.throws(() => combined(day, [...parts.slice(1), { ...parts[0], unit: "holding" }]));
  assert.throws(() => combined("2027-01-01", parts));
  const large = snapshot(plan[0], day, source(Array.from({ length: 405 }, (_, i) => 10000 + i)));
  const report = managerReport(plan[0], large, "اختبار");
  assert.equal(report.preview.rows.length, 20);
  assert.equal(report.pdf.rows.length, 100);
  assert.equal(report.pdf.rows[0].length, 13);
  assert.doesNotMatch(JSON.stringify(report), /0911234567/);
  assert.match(managerReport(plan[0], parts[0], "اختبار").caption, /30,000/);
  assert.equal(managerReport(plan[0], snapshot(plan[0], day, source([9800])), "اختبار").preview.rows.length, 0);
});
test("scheduled reports run serially even after a failure", async () => {
  const events = [];
  const first = queue.serializeReport(async () => {
    events.push(1);
    await new Promise((r) => setImmediate(r));
    events.push(2);
    throw Error("demo");
  });
  const second = queue.serializeReport(async () => events.push(3));
  await assert.rejects(first);
  await second;
  assert.deepEqual(events, [1, 2, 3]);
});
test("scheduled QR targets, saved PDF scope, revocation and unconfirmed delivery", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: date("09:30").getTime() });
  const old = process.env;
  process.env = {
    ...old,
    WHATSAPP_MANAGER_DEBT: "true",
    WHATSAPP_QR_ALLOWED: "true",
    WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true",
  };
  t.after(() => {
    process.env = old;
  });
  const phone = "+218910000001";
  let grant = true,
    fail = false,
    active = false;
  const events = [],
    sent = [];
  let record;
  const db = {
    rpc: async () => ({ data: [{ unit_id: "gr", lease: "test" }] }),
    from: (table) => {
      const filters = {};
      let patch;
      const q = {
        eq(k, v) {
          filters[k] = v;
          return q;
        },
        gt() {
          return q;
        },
        order() {
          return q;
        },
        limit() {
          return q;
        },
        select() {
          return q;
        },
        update(v) {
          patch = v;
          return q;
        },
        async single() {
          return { data: { provider: "qr", enabled: true } };
        },
        async maybeSingle() {
          if (table === "whatsapp_debt_managers")
            return { data: grant && filters.scope === "gr" ? { name: "test", phone } : null };
          if (table === "whatsapp_report_users") return { data: null };
          if (table === "whatsapp_center_sessions")
            return { data: active ? { state: { step: "debtRank" } } : null };
          if (patch) {
            events.push(patch.state);
            record = { ...record, ...patch, unit: "gr" };
            return { data: { token: "test" } };
          }
          return { data: filters.recipient === phone && record.state === "sent" ? record : null };
        },
      };
      return q;
    },
  };
  const mod = load("manager-schedule", {
    "./whatsapp-manager-plan": logic,
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "./whatsapp-qr-runtime": {
      qrStatus: () => ({ status: "connected" }),
      sendManagerPreview: async (p, c, img) => {
        if (fail) throw Error();
        sent.push([p, c, img]);
      },
    },
    "./whatsapp-top-debt-image": { debtImage: async () => "png" },
    "./whatsapp-actual-debt": { readActualDebt: async () => ({ data: source([500, 10000]) }) },
  });
  await mod.managerTick();
  assert.deepEqual(events, ["sending", "sent"]);
  assert.equal(sent[0][0], phone);
  assert.match(sent[0][1], /10,500/);
  assert.equal(sent[0][2], "png");
  const daily = await mod.scheduledPdf(db, phone, "PDF");
  assert.equal(daily.report.rows.length, 1);
  assert.equal(await mod.scheduledPdf(db, phone, "PDF 9"), undefined);
  assert.equal(await mod.scheduledPdf(db, "+218910000002", "PDF"), undefined);
  active = true;
  assert.equal(await mod.scheduledPdf(db, phone, "PDF"), undefined);
  assert.ok(await mod.scheduledPdf(db, phone, "PDF 1"));
  grant = false;
  assert.equal(await daily.allowed(), false);
  await mod.managerTick();
  assert.equal(events.at(-1), "retry");
  grant = true;
  fail = true;
  await mod.managerTick();
  assert.equal(events.at(-1), "unknown");
});

test("trial claims only pending slots, pins the approved account and isolates PDFs and receipts", async t => {
  const now = date("00:30").getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  const old = process.env;
  process.env = { ...old, RENDER_EXTERNAL_HOSTNAME:"qararah-hr.onrender.com", WHATSAPP_MANAGER_DEBT:"false",
    WHATSAPP_QR_ALLOWED:"true", WHATSAPP_ALLOW_ELEVATED_ERP_PILOT:"true" };
  t.after(() => {process.env=old;});
  const phone = "+218910004894", other = "+218920004894", sends = [];
  let approved = true, ambiguous = false;
  const row = {seq:1, state:"pending", attempts:0};
  const db = {from(table) {
    const filters = {};
    let mutation;
    const q = {
      select(){return q;}, eq(k,v){filters[k]=v;return q;}, update(v){mutation=v;return q;},
      order(){return q;}, limit(){return q;},
      single(){return {data:{provider:"qr",enabled:true}};},
      in(){Object.assign(row,mutation);return {};},
      then(ok){ok({data:[{phone:other,id:1},{phone,id:2}]});},
      maybeSingle(){
        assert.equal(table,"whatsapp_manager_trial");
        if (!Object.entries(filters).every(([k,v])=>row[k]===v)) return {data:null};
        return {data:Object.assign(row,mutation)};
      }
    };
    return q;
  }};
  const trial=load("manager-trial",{
    "node:crypto":{randomUUID:()=>"boot"},
    "./whatsapp-owner":{customerTrialRecipient:(p,id)=>approved && p===phone && id===2},
    "./whatsapp-manager-plan":logic,
    "./whatsapp-manager-schedule":{prepareManagerReport:async slot=>({
      data:snapshot(slot,day,source([500,15000])),caption:"trial",image:Buffer.from("png")})},
    "./whatsapp-qr-runtime":{qrStatus:()=>({status:"connected"}),sendManagerPreview:async (p,c,i,ack)=>{
      sends.push(p);if(ambiguous) throw Error("unknown");await ack();
    }}
  });
  const tick=()=>trial.runTrialSlot(db,1,0,now);
  await trial.runTrialSlot(db,1,0,now+1);
  assert.equal(sends.length,0);
  await Promise.all([tick(),tick()]);
  await tick();
  assert.deepEqual(sends,[phone]);
  assert.equal(row.state,"sent");
  assert.ok(row.delivered_at);
  assert.equal(await trial.trialPdf(db,other,"PDF 1"),undefined);
  const pdf=await trial.trialPdf(db,phone,"PDF 1");
  assert.equal(pdf.report.rows.length,1);
  approved=false;
  assert.equal(await pdf.allowed(),false);
  Object.assign(row,{state:"pending",attempts:0});
  await tick();
  assert.equal(sends.length,1);
  approved=true; ambiguous=true;
  await tick();await tick();
  assert.equal(row.state,"unknown");
  assert.equal(sends.length,2);
});
