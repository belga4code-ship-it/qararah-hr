import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as branches from "../src/lib/whatsapp-branch-dialogue-policy.ts";

const admin = "+10000000001";
const env = {
  WHATSAPP_HEALTH_ADMIN_PHONE: admin,
  WHATSAPP_BRANCH_MONITOR: "true",
  WHATSAPP_QR_ALLOWED: "true",
  WHATSAPP_ERP_READ_ONLY_CONFIRMED: "true",
};
function load(name, mocks = {}, now = 0, warn = () => {}) {
  const out = {};
  const source = readFileSync("src/lib/whatsapp-branch-" + name + ".ts", "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mods = {
    "./whatsapp-report-policy": policy,
    "./whatsapp-branch-dialogue-policy": branches,
    ...mocks,
  };
  new Function("require", "exports", "process", "Date", "console", js)(
    (key) => mods[key], out, { env }, now || Date, { ...console, warn },
  );
  return out;
}
const config = {
  id: "gr",
  company: "demo",
  url: "https://test.invalid",
  key: "hidden",
  secret: "hidden",
  source: "saved",
};
const scope = new Map([
  ["gr", new Set(["sales_center", "stock", "branch_manager", "customer_group_profit", "reps_center"])],
]);
const today = "2026-01-10";
function fixture(stockRequest, configs = [config]) {
  return load("health", {
    "./erpnext-sales": { branchConnections: async () => configs },
    "./erpnext-stock": { stockRequest },
  });
}
test("only designated active holding admin can get diagnostics; no privilege by number alone", () => {
  const { mayCheck } = fixture();
  const u = { enabled: true, branch_id: "holding" };
  assert.ok(mayCheck(u, admin, scope, "details"));
  assert.equal(mayCheck(u, admin, new Map(), "quick"), false);
  assert.equal(mayCheck({ ...u, enabled: false }, admin, scope, "details"), false);
  assert.equal(mayCheck({ ...u, owner_mode: true }, admin + "1", scope, "details"), false);
  assert.equal(mayCheck({ ...u, branch_id: "gr" }, admin, scope, "details"), false);
});
test("full check separates empty transactions, missing report access and transport errors", async () => {
  const calls = [];
  const { checkBranches, healthText } = fixture(async (c, path, p, ms) => {
    calls.push([path, p]);
    assert.ok(ms <= 12000);
    if (path.includes("Company")) return { data: { name: c.company } };
    if (p.report_name === "Gross Profit") throw Error("HTTP 403 hidden");
    if (p.report_name) return { message: { result: [] } };
    return { data: path.includes("Payment") ? [{ posting_date: today }] : [] };
  });
  const rows = await checkBranches(scope, "full", today);
  assert.equal(rows[0].ok, true);
  assert.equal(rows[0].checks.length, 8);
  assert.equal(rows[0].checks.filter((c) => !c.ok).length, 1);
  const text = healthText(rows, "full", true);
  assert.match(text, /لا توجد حركة/);
  assert.match(text, /2026-01-10/);
  assert.match(text, /رفض صلاحية قراءة API \(HTTP 403\)/);
  assert.doesNotMatch(text, /hidden/);
  assert.doesNotMatch(healthText(rows, "full", false), /صلاحية قراءة API|HTTP 403/);
  assert.equal(calls.length, 9);
});
test("quick checks diagnose fetch causes and ERP status codes without disclosing request data", async () => {
  const network = (code) => Object.assign(new Error("hidden endpoint"), { code });
  const wrapped = (cause) => new TypeError("fetch failed", { cause });
  const cyclic = new Error("hidden");
  cyclic.cause = cyclic;
  for (const [error, expected] of [
    [wrapped(network("ENOTFOUND")), /فشل DNS.*ENOTFOUND/],
    [wrapped(wrapped(network("EAI_AGAIN"))), /DNS مؤقت/],
    [wrapped(new AggregateError([new Error("hidden"), network("ECONNREFUSED")])), /رفض الخادم الاتصال/],
    [wrapped(network("ECONNRESET")), /انقطع الاتصال/],
    [wrapped(network("UND_ERR_CONNECT_TIMEOUT")), /مهلة/],
    [network("ETIMEDOUT"), /مهلة/],
    [wrapped(network("UNABLE_TO_VERIFY_LEAF_SIGNATURE")), /SSL/],
    [wrapped(network("ERR_TLS_CERT_ALTNAME_INVALID")), /SSL/],
    [wrapped(network("CERT_HAS_EXPIRED")), /SSL/],
    [wrapped(new Error("unexpected redirect")), /إعادة توجيه/],
    [new Error("تعذر قراءة ERPNext (HTTP 401)."), /رفض المصادقة.*401/],
    [new Error("HTTP 403 hidden"), /رفض صلاحية.*403/],
    [new Error("HTTP 429"), /طلبات كثيرة.*429/],
    [new Error("HTTP 503"), /خدمة ERPNext غير متاحة.*503/],
    [new Error("HTTP 504"), /مهلة.*504/],
    [new Error("HTTP 500"), /خطأ في خدمة ERPNext.*500/],
    [new SyntaxError("hidden HTTP 403"), /استجابة ERPNext غير صالحة/],
    [wrapped(cyclic), /تعذر الاتصال/],
  ]) {
    const { checkBranches, healthText } = fixture(async () => { throw error; });
    const rows = await checkBranches(scope, "quick", today);
    assert.equal(rows[0].ok, false);
    assert.match(rows[0].issue, expected);
    assert.match(healthText(rows, "quick", true), expected);
    assert.doesNotMatch(healthText(rows, "quick", true), /hidden|test\.invalid/);
    assert.doesNotMatch(healthText(rows, "quick", false), expected);
  }
});
test("fast failures display milliseconds while unchecked branches show no latency", async () => {
  const { checkBranches, healthText } = fixture(async () => ({}));
  const [row] = await checkBranches(scope, "quick", today);
  assert.match(row.issue, /استجابة ERPNext غير صالحة/);
  const format = (ms, ok = false) => healthText([{ ...row, ms, ok }], "quick", true);
  assert.match(format(0), /أقل من مللي ثانية/);
  assert.match(format(7), /7 مللي ثانية/);
  assert.match(format(600), /0\.6 ث/);
  assert.doesNotMatch(format(0, null), /مللي ثانية|0\.0 ث/);
});
test("report DNS failures are visible in safe logs and admin guidance, with company status preserved", async () => {
  const warnings = [];
  const { checkBranches, healthText } = load("health", {
    "./erpnext-sales": { branchConnections: async () => [config] },
    "./erpnext-stock": { stockRequest: async (_, path) => {
      if (path.includes("Company")) return { data: { name: config.company } };
      throw new TypeError("hidden", { cause: { code: "ENOTFOUND", hostname: "test.invalid" } });
    } },
  }, 0, (...args) => warnings.push(args.join(" ")));
  const rows = await checkBranches(new Map([["gr", new Set(["stock"])]]), "full", today);
  assert.equal(rows[0].ok, true);
  assert.equal(rows[0].checks[0].ok, false);
  assert.match(healthText(rows, "full", true), /تفويض DNS/);
  assert.doesNotMatch(healthText(rows, "full", false), /DNS|ENOTFOUND|النطاق/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"branch":"gr".*ENOTFOUND/);
  assert.doesNotMatch(warnings[0], /hidden|test\.invalid|demo/);
});
test("quick checks company identity, activity uses only authorized queries, missing config stays unknown", async () => {
  const calls = [];
  const { checkBranches } = fixture(async (c, path) => {
    calls.push(path);
    return { data: path.includes("Company") ? { name: c.company } : [] };
  });
  const limited = new Map([
    ["gr", new Set(["sales_month"])],
    ["enbaak", new Set(["stock"])],
  ]);
  const rows = await checkBranches(limited, "quick", today);
  assert.deepEqual(
    rows.map((r) => r.ok),
    [true, null],
  );
  assert.equal(calls.length, 1);
  await checkBranches(limited, "activity", today);
  assert.equal(calls.length, 3);
  assert.ok(!calls.some((p) => p.includes("Payment")));
  assert.equal(
    (await fixture(async () => ({ data: { name: "wrong" } })).checkBranches(scope, "quick", today))[0].ok,
    false,
  );
  const timeout = fixture(async () => {
    throw new DOMException("private", "TimeoutError");
  });
  assert.match((await timeout.checkBranches(scope, "quick", today))[0].issue, /مهلة/);
});
test("outage starts after adjacent failing slots, survives unknown results and ends once", () => {
  const { transition } = load("monitor");
  const good = transition(null, 1, true).state;
  const one = transition(good, 2, false);
  assert.equal(one.event, null);
  assert.equal(transition(one.state, 4, false).event, null);
  const two = transition(one.state, 3, false);
  assert.equal(two.event, "down");
  assert.equal(two.started, 2);
  assert.equal(two.state.last_success, 1);
  assert.equal(transition(two.state, 3, true), null);
  const unknown = transition(two.state, 4, null);
  assert.equal(unknown.event, null);
  const up = transition(unknown.state, 5, true);
  assert.equal(up.event, "up");
  assert.equal(up.started, 2);
  assert.equal(transition(up.state, 6, true).event, null);
});
test("persistent claims deduplicate alert and recovery and recheck recipient before send", async () => {
  let slot = 100,
    ok = true,
    revoke = false;
  const history = [],
    claims = [],
    sent = [];
  const user = {
    id: "demo",
    phone: admin,
    enabled: true,
    branch_id: "holding",
    allowed_commands: ["report"],
  };
  const commands = [{ enabled: true, phrase: "report", branch_id: "gr", report_key: "sales_center" }];
  const db = {
    from(table) {
      let insert,
        filters = {};
      const matches = (row) => Object.entries(filters).every(([key, v]) => row[key] === v);
      return {
        select() {
          return this;
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        eq() {
          return table === "whatsapp_report_commands" ? { data: commands } : this;
        },
        single: () => ({ data: { enabled: true, provider: "qr" } }),
        in: () => ({ data: user.enabled ? [user] : [] }),
        match(where) {
          filters = where;
          return this;
        },
        upsert(row) {
          insert = row;
          return this;
        },
        update(patch) {
          return {
            match(where) {
              filters = where;
              Object.assign(claims.find(matches), patch);
              return {};
            },
          };
        },
        maybeSingle() {
          if (table === "whatsapp_branch_checks") {
            if (insert) history.push(insert);
            return { data: history.at(-1) || null };
          }
          if (!insert) return { data: claims.find(matches) };
          filters = insert;
          if (claims.some(matches)) return { data: null };
          claims.push({ ...insert });
          if (revoke) user.enabled = false;
          return { data: insert };
        },
      };
    },
  };
  const { monitorBranches } = load(
    "monitor",
    {
      "./whatsapp-branch-health": {
        ...fixture(),
        checkBranches: async () => [{ id: "gr", name: "demo", ok, ms: 1, issue: "test" }],
      },
      "./whatsapp-qr-runtime": {
        qrStatus: () => ({ status: "connected" }),
        sendQrReport: async (...args) => sent.push(args),
      },
    },
    class extends Date {
      static now() {
        return slot * 900000;
      }
    },
  );
  for (const value of [true, false, false, false, true, true, false]) {
    ok = value;
    await monitorBranches(db, slot);
    slot++;
  }
  assert.equal(sent.length, 2);
  assert.match(sent[0][1], /تعذر/);
  assert.match(sent[1][1], /رجع/);
  revoke = true;
  await monitorBranches(db, slot);
  assert.equal(sent.length, 2);
  assert.equal(claims.at(-1).status, "cancelled");
});
