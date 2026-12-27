import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as dialogue from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as errors from "../src/lib/whatsapp-report-errors.ts";

function load(path, mocks, extra = "") {
  const source = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const code = ts.transpileModule(source + extra, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const mod = { exports: {} };
  new Function("module", "exports", "require", code)(mod, mod.exports, name => mocks[name] || {});
  return mod.exports;
}

test("QR and Cloud share a sender lock through evaluation, delivery and retry", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let provider, user, lookup, evaluation, delivery, serial = 0, claims = 0;
  const notices = [], calls = [], logs = [], ids = new Set();
  const command = { phrase: "تقرير خاص", report_key: "sales", branch_id: "sabaa", enabled: true };
  const enabled = { enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase] };
  user = enabled;
  const db = { from(table) {
    return {
      select() { return this; }, eq() { return this; },
      upsert(row) { this.id = row.message_id; return this; },
      update(row) { logs.push(row); return this; },
      then(resolve) { resolve({ data: [command] }); },
      single() { return this.maybeSingle(); },
      async maybeSingle() {
        if (table === "whatsapp_report_settings") return { data: { enabled: true, provider } };
        if (table === "whatsapp_report_users") { await lookup; return { data: user }; }
        if (ids.has(this.id)) return { data: null };
        ids.add(this.id);
        return { data: { id: this.id, status: "received" } };
      },
    };
  } };
  const mocks = {
    "@/lib/whatsapp-owner": { pilotPhone: () => false },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-report-policy": policy,
    "@/lib/whatsapp-branch-dialogue-policy": dialogue,
    "@/lib/whatsapp-report-errors": errors,
    "@/lib/whatsapp-catalog-policy": { isCatalogRequest: () => false },
    "@/lib/whatsapp-group-interaction": { parseGroupInteraction: () => null },
    "@/lib/whatsapp-pdf-retry": { claimPdfRetry: async () => { claims++; return null; } },
    "@/lib/whatsapp-reports": { ...policy, validMetaSignature: () => true,
      evaluateReportRequest: async (phone, phrase) => {
        calls.push([phone, phrase]);
        if (phone.endsWith("1")) await evaluation;
        return user?.enabled ? { status: "success", text: "نتيجة" } : { status: "denied" };
      },
      sendWhatsAppText: async (_, text) => { notices.push(text); },
      sendWhatsAppReport: async phone => { if (phone.endsWith("1")) await delivery; },
    },
  };
  mocks["@/lib/whatsapp-center-input"] = load("lib/whatsapp-center-input.ts", mocks);
  mocks["@/lib/whatsapp-busy"] = load("lib/whatsapp-busy.ts", mocks);
  const { POST } = load("app/api/whatsapp-reports/webhook/route.ts", mocks);
  // Load another copy as a separate Next bundle would.
  mocks["@/lib/whatsapp-busy"] = load("lib/whatsapp-busy.ts", mocks);
  const { handleMessage } = load("lib/whatsapp-qr-runtime.ts", mocks, "\nexport { handleMessage };");
  const phone = "218900000001";
  const cloud = (body, from = phone, id = String(++serial)) => {
    provider = "cloud";
    const messages = [body].flat().map((text, i) => ({ id: id + "-" + i, from, type: "text", text: { body: text } }));
    return POST(new Request("https://example.invalid", { method: "POST",
      body: JSON.stringify({ entry: [{ changes: [{ value: { messages } }] }] }) }));
  };
  const qr = body => {
    provider = "qr";
    return handleMessage({ sendMessage: async (_, { text }) => {
      if (text === "نتيجة") await delivery;
      else { notices.push(text); throw new Error("offline"); }
    } }, { key: { id: String(++serial), remoteJid: phone + ":2@s.whatsapp.net" }, message: { conversation: body } });
  };
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  let finish;
  delivery = new Promise(resolve => { finish = resolve; });
  const pending = cloud(["شن بعنا اليوم", "مركز المبيعات"]);
  await flush();
  await qr("إعادة PDF");
  assert.equal(claims, 0);
  assert.equal(calls.length, 1);
  assert.equal(logs.filter(row => row.status === "ignored").length, 2);
  await cloud("مساعدة", "218900000002");
  assert.equal(calls.length, 2);
  await tick(1999);
  assert.deepEqual(notices, []);
  await tick(1);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /الانتظار/);
  assert(!notices[0].includes(phone));
  await tick(5000);
  finish();
  await pending;
  assert.equal(notices.length, 1);

  evaluation = new Promise(resolve => { finish = resolve; });
  const slow = qr("مركز المبيعات");
  await flush();
  await cloud("10");
  assert.equal(calls.length, 3);
  await tick(2000);
  assert.equal(notices.length, 2);
  finish();
  await slow;
  await cloud("10", phone, "same");
  await cloud("10", phone, "same");
  assert.equal(calls.length, 4);
  await tick(3000);
  assert.equal(notices.length, 2);

  for (user of [null, { ...enabled, enabled: false }, { ...enabled, allowed_commands: [] }]) {
    evaluation = new Promise(resolve => { finish = resolve; });
    const denied = cloud(command.phrase);
    await flush();
    await tick(2000);
    finish();
    await denied;
    assert.equal(notices.length, 2);
  }
  user = enabled;
  let resume;
  lookup = new Promise(resolve => { resume = resolve; });
  delivery = new Promise(resolve => { finish = resolve; });
  const stale = qr("10");
  await flush();
  await tick(2000);
  finish();
  await stale;
  resume();
  await flush();
  assert.equal(notices.length, 2);

  user = null;
  await cloud("إعادة PDF");
  await qr("إعادة PDF");
  assert.equal(notices.length, 2);
  user = enabled;
  const before = calls.length;
  let fail;
  delivery = new Promise((_, reject) => { fail = reject; });
  const failing = cloud(command.phrase);
  await flush();
  fail(new Error("offline"));
  await failing;
  assert.equal(logs.at(-1).status, "failed");
  delivery = undefined;
  await qr("10");
  assert.equal(calls.length, before + 2);
  assert.equal(logs.at(-1).status, "success");
});
