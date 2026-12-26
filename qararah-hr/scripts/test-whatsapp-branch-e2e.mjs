import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as dialoguePolicy from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as region from "../src/lib/whatsapp-regional-report.ts";
import * as metrics from "../src/lib/whatsapp-report-metrics.ts";
const nativeRequire = createRequire(import.meta.url);
function compile(file, mocks) {
  const code = ts.transpileModule(readFileSync(new URL(`../src/lib/${file}`, import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  return module.exports;
}
test("two WhatsApp requests create one regional sales report and let the manager request a branch", async () => {
  const ids = ["sabaa", "wadi_al_rabee", "ain_zara"];
  const commands = ids.map((id, index) => ({ phrase: `sales-${index}`, report_key: "sales_today", branch_id: id, enabled: true }));
  const user = { name: "مدير", branch_id: "holding", enabled: true, allowed_commands: commands.map(item => item.phrase) };
  const sessions = new Map();
  const store = {
    beginBranchDialogue: async (sender, report_key, request_text) => sessions.set(sender, { sender, report_key, request_text, state: "pending", nonce: "N", branch_ids: [] }),
    readBranchDialogue: async sender => sessions.get(sender) || null,
    claimBranchDialogue: async session => { if (session.state !== "pending") return false; session.state = "processing"; return true; },
    finishBranchDialogue: async (session, ids) => { if (ids) Object.assign(session, { state: "ready", branch_ids: ids }); else sessions.delete(session.sender); return true; },
    cancelBranchDialogue: async sender => sessions.delete(sender),
  };
  const calls = [];
  const sources = { fetchBranchCompanyCurrency: async () => "LYD", fetchSalesReport: async ({ branch }) => {
    calls.push(branch); return { branchName: branch, rows: [{ indent: 0, entity: "ALL", total: ({ sabaa: 100.9, wadi_al_rabee: 200.8, ain_zara: 300.7 })[branch] }], fetchedAt: "2026-12-23T10:00:00Z" }; } };
  const dialogueMocks = { "server-only": {}, "@/lib/whatsapp-report-policy": policy, "@/lib/whatsapp-branch-dialogue-policy": dialoguePolicy,
    "@/lib/whatsapp-branch-dialogue-store": store, "@/lib/whatsapp-regional-report": region, "@/lib/erpnext-sales": sources,
    "@/lib/whatsapp-group-context": { saveGroupContext: async () => true } };
  const dialogue = compile("whatsapp-branch-dialogue.ts", dialogueMocks);
  const db = { from: table => ({ select: () => ({ eq: () => table === "whatsapp_report_users" ?
    { maybeSingle: async () => ({ data: user, error: null }) } : Promise.resolve({ data: commands, error: null }) }) }) };
  const evalMocks = { "server-only": {}, "node:crypto": nativeRequire("node:crypto"),
    "@/lib/whatsapp-centers": {handleCenter: async () => null},
    "@/lib/whatsapp-center-input": {centerInput: s => s, legacyRequests: new Map()},
    "@/lib/whatsapp-catalog-policy": { isCatalogRequest: () => false },
    "@/lib/supabase/admin": { createAdminClient: () => db }, "@/lib/whatsapp-report-policy": policy,
    "@/lib/whatsapp-report-metrics": metrics, "@/lib/whatsapp-branch-dialogue": dialogue,
    "@/lib/whatsapp-branch-dialogue-store": store, "@/lib/erpnext-sales": sources,
    "@/lib/qararah-exchange": { tripoliDate: () => "2026-12-23" },
    "@/lib/whatsapp-report-export": { formatWhatsAppNumber: n => String(Math.trunc(n)) } };
  const reports = compile("whatsapp-reports.ts", evalMocks);
  const old = process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED; process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = "true";
  try {
    const menu = await reports.evaluateReportRequest("+218900000001", "4", { saveInteraction: true });
    assert.match(menu.text, /11\. جميع فروع طرابلس/); assert.equal(calls.length, 0);
    const summary = await reports.evaluateReportRequest("+218900000001", "11", { saveInteraction: true });
    assert.equal(summary.status, "success"); assert.deepEqual(calls, ids);
    assert.match(summary.text, /المبيعات LYD: 602/); assert.match(summary.text, /قبل حذف الكسور/);
    assert.equal(summary.document.rows.length, 3); assert.equal(summary.document.retryPermissions.length, 3);
    const detail = await reports.evaluateReportRequest("+218900000001", "تفاصيل السبعة", { saveInteraction: true });
    assert.equal(detail.branch, "sabaa"); assert.equal(calls.at(-1), "sabaa");
    assert.equal(detail.retryCommand, commands[0].phrase);
  } finally { if (old === undefined) delete process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED; else process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = old; }
});
