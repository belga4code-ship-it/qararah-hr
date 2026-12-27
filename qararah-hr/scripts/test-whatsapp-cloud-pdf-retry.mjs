import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as errors from "../src/lib/whatsapp-report-errors.ts";

test("Cloud saves a failed PDF and retries the snapshot without generating Excel", async () => {
  let retryState = "none", sends = [], messages = [], log = [];
  const chain = { upsert() { return this; }, update(value) { log.push(value); return this; }, eq() { return this; }, select() { return this; },
    maybeSingle: async () => ({ data: { id: "log", status: "received" }, error: null }) };
  const settings = { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: { enabled: true, provider: "cloud" } }) };
  const commands = { select() { return this; }, eq() { return this; }, then(resolve) { resolve({ data: [] }); } };
  const db = { from: name => name === "whatsapp_report_settings" ? settings : name === "whatsapp_report_commands" ? commands : chain };
  const mocks = {
    "@/lib/whatsapp-owner": { pilotPhone: () => false },
    "@/lib/whatsapp-busy": { isEnabledWhatsAppSender: async () => true, beginWhatsAppOperation: () => ({ stopWaiting() {}, release() {} }) },
    "@/lib/whatsapp-center-input": { isCenterInput: () => false },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-report-policy": { ...policy, canRunCommand: () => true, resolveReportCommand: () => ({}) },
    "@/lib/whatsapp-branch-dialogue-policy": { branchChoice: () => null, branchDetailRequest: () => null, isBranchDetailMenu: () => false },
    "@/lib/whatsapp-group-interaction": { parseGroupInteraction: () => null },
    "@/lib/whatsapp-report-errors": errors,
    "@/lib/whatsapp-pdf-retry": {
      savePdfRetry: async () => { retryState = "pending"; return "pdf-id"; },
      finishPdfRetry: async (_, sent) => { retryState = sent ? "sent" : "failed"; return true; },
      claimPdfRetry: async () => retryState === "failed" ? { id: "pdf-id", report: { key: "customer_group_details" } } : null,
    },
    "@/lib/whatsapp-reports": { normalizeCommand: String, normalizePhone: value => `+${value}`, validMetaSignature: () => true,
      evaluateReportRequest: async () => ({ status: "success", userName: "مدير", reportKey: "customer_group_collections", branch: "sabaa", source: "ERPNext", text: "ملخص", document: { formats: ["pdf"] }, retryCommand: "تحصيل مجموعات العملاء السبعة" }),
      sendWhatsAppText: async (_, text) => { messages.push(text); },
      sendWhatsAppReport: async (_, body, report) => { sends.push({ body, formats: report.formats }); if (sends.length === 1) throw new errors.ReportFileDeliveryError("PDF", Error("offline")); } },
  };
  const code = ts.transpileModule(readFileSync(new URL("../src/app/api/whatsapp-reports/webhook/route.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} }; new Function("module", "exports", "require", code)(mod, mod.exports, name => mocks[name] || {});
  const call = text => mod.exports.POST(new Request("https://example.invalid", { method: "POST", body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: text, from: "218900000000", type: "text", text: { body: text } }] } }] }] }) }));
  await call("10"); assert.equal(retryState, "failed"); assert(messages.some(text => text.includes("إعادة PDF")));
  await call("إعادة PDF"); assert.equal(retryState, "sent"); assert.deepEqual(sends[1].formats, ["pdf"]); assert.equal(sends[1].body, "");
});
