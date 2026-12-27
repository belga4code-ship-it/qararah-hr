import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

function load(name, mocks = {}, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync("src/lib/whatsapp-" + name + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const result = {};
  new Function("exports", "require", ...Object.keys(globals), outputText)(result, key => {
    assert.ok(Object.hasOwn(mocks, key), key);
    return mocks[key];
  }, ...Object.values(globals));
  return result;
}

function fixture() {
  const state = {
    env: { WHATSAPP_QR_ALLOWED: "true", WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true" },
    now: "2027-05-01T06:00:00Z",
    owner: { id: "test", enabled: true, owner_mode: true, greet_summary: true, branch_id: "holding",
      phone: "+12025550100", allowed_commands: ["a", "b"] },
    sent: [], calls: [], claims: new Map(), alert: "",
  };
  const tables = {
    whatsapp_report_settings: [{ id: true, enabled: true, provider: "qr" }],
    whatsapp_report_users: [state.owner],
    whatsapp_report_commands: [
      ["a", "sales_center", "gr"], ["b", "reps_center", "sabaa"], ["c", "sales_center", "sabaa"],
      ["a", "sales_center", "unknown"], ["a", "sales_center", "holding", false],
    ].map(([phrase, report_key, branch_id, enabled = true]) => ({ phrase, report_key, branch_id, enabled })),
  };
  const db = { from(name) {
    const rows = name === "whatsapp_owner_deliveries" ? [...state.claims.values()] : tables[name];
    assert.ok(rows);
    return {
      data: rows, select() { return this; },
      eq(k, v) { this.data = this.data.filter(row => row[k] === v); return this; },
      single() { return { data: this.data[0] }; }, maybeSingle() { return this.single(); },
      upsert(slot, options) {
        assert.deepEqual(options, { onConflict: "local_date,job", ignoreDuplicates: true });
        const key = JSON.stringify(slot);
        this.data = state.claims.has(key) ? [] : [slot];
        if (this.data.length) state.claims.set(key, { ...slot });
        return this;
      },
      update(values) { return { match(slot) { Object.assign(state.claims.get(JSON.stringify(slot)), values); return {}; } }; },
    };
  } };
  state.worker = () => load("owner-schedule", {
    "server-only": {},
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-report-policy": load("report-policy"),
    "@/lib/whatsapp-branch-dialogue-policy": load("branch-dialogue-policy"),
    "@/lib/whatsapp-qr-runtime": { qrStatus: () => ({ status: "connected" }), sendQrReport: (...args) => {
      state.sent.push(args);
      if (state.fail) throw Error("partial");
    } },
    "@/lib/whatsapp-period-report": { periodReport: (...args) => {
      state.calls.push(args);
      state.change?.();
      return { title: "test", period: "test", summary: ["summary"] };
    } },
    "@/lib/whatsapp-owner-finance": { ownerFinance: (...args) => { state.calls.push(args); return state.alert; } },
  }, {
    globalThis: {}, process: { env: state.env }, console: { error() {} },
    Date: class extends Date { constructor() { super(state.now); } },
    setInterval(fn) { state.tick = fn; return { unref() {} }; },
  });
  return state;
}

test("disabled by default, concurrent workers share separate Saturday and monthly slots", async () => {
  const s = fixture();
  const worker = s.worker();
  worker.startOwnerSchedule();
  assert.equal(s.tick, undefined);
  s.env.WHATSAPP_OWNER_SCHEDULE = "true";
  worker.startOwnerSchedule();
  s.worker().startOwnerSchedule();
  await setImmediate();
  assert.equal(s.sent.length, 2);
  assert.deepEqual(s.calls.slice(0, 2), [[["gr"], "lastWeek", "2027-05-01"], [["gr"], "lastWeek", "2027-05-01"]]);
  assert.equal(s.calls.at(-1)[1], "lastMonth");
  const jobs = time => worker.ownerScheduleWindow(new Date("2027-05-15T" + time + "Z")).jobs;
  assert.deepEqual(jobs("05:59:59"), []);
  assert.deepEqual(jobs("06:00:00"), ["lastWeek", "month"]);
  assert.deepEqual(jobs("07:00:00"), []);
});

test("revocation, reassignment and phone changes during generation cancel delivery", async () => {
  for (const change of [{ allowed_commands: ["b"] }, { owner_mode: false }, { phone: "+12025550101" }]) {
    const s = fixture();
    s.env.WHATSAPP_OWNER_SCHEDULE = "true";
    s.now = "2027-05-08T06:30:00Z";
    s.change = () => Object.assign(s.owner, change);
    s.worker().startOwnerSchedule();
    await setImmediate();
    assert.equal(s.sent.length, 0);
    assert.equal([...s.claims.values()][0].status, "cancelled");
  }
});

test("alerts use per-key grants, skip empty results and retain a failed claim across restarts", async () => {
  const s = fixture();
  s.env.WHATSAPP_OWNER_SCHEDULE = "true";
  s.now = "2027-05-02T08:00:00Z";
  s.worker().startOwnerSchedule();
  assert.equal(s.calls.length, 0);
  s.env.WHATSAPP_OWNER_ALERTS = "true";
  await s.tick();
  await s.tick();
  assert.deepEqual(s.calls, [[{ sales_center: ["gr"], reps_center: ["sabaa"] }, "alerts", "2027-05-02"]]);
  assert.equal(s.claims.size, 0);
  s.alert = "exception";
  s.fail = true;
  s.now = "2027-05-02T09:00:00Z";
  await s.tick();
  s.worker().startOwnerSchedule();
  await setImmediate();
  assert.equal(s.sent.length, 1);
  assert.equal([...s.claims.values()][0].status, "failed");
});

test("migration enforces daily uniqueness and restricts clients", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  await db.exec(readFileSync("supabase/migrations/20261227120000_whatsapp_owner_schedule.sql", "utf8"));
  await db.exec("set role service_role");
  const claim = () => db.query("insert into whatsapp_owner_deliveries(local_date,job) values ('2027-05-01','alerts') on conflict(local_date,job) do nothing returning job");
  assert.equal((await claim()).rows.length, 1);
  assert.equal((await claim()).rows.length, 0);
  await db.exec("update whatsapp_owner_deliveries set status='sent'");
  await db.exec("set role authenticated");
  await assert.rejects(claim(), /permission denied/);
});
