import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as branches from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as regional from "../src/lib/whatsapp-regional-report.ts";

function setup() {
  const sessions = new Map(), runs = [], savedGroups = [];
  const store = {
    beginBranchDialogue: async (sender, report_key, request_text) => sessions.set(sender, { sender, report_key, request_text, state: "pending", nonce: "id", branch_ids: [], expires_at: "2099-01-01" }),
    readBranchDialogue: async sender => sessions.get(sender) || null,
    claimBranchDialogue: async session => { const current = sessions.get(session.sender); if (!current || current.state !== "pending") return false; current.state = "processing"; return true; },
    finishBranchDialogue: async (session, ids) => { if (ids) Object.assign(sessions.get(session.sender), { state: "ready", branch_ids: ids }); else sessions.delete(session.sender); return true; },
    cancelBranchDialogue: async sender => sessions.delete(sender),
  };
  const mocks = { "server-only": {}, "@/lib/whatsapp-report-policy": policy, "@/lib/whatsapp-branch-dialogue-policy": branches,
    "@/lib/whatsapp-branch-dialogue-store": store, "@/lib/whatsapp-regional-report": regional,
    "@/lib/erpnext-sales": { fetchBranchCompanyCurrency: async () => "LYD" },
    "@/lib/whatsapp-group-context": { saveGroupContext: async value => { savedGroups.push(value); return true; } } };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-branch-dialogue.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} }; new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  const run = async (key, id, request) => {
    runs.push({ key, id, request });
    if (id === "wadi_al_rabee") throw Error("offline");
    const document = { key, title: "تقرير", branchId: id, branch: id, period: "2026-12", source: "ERPNext", updatedAt: "2026-12-23", summary: [], columns: [],
      rows: key === "customer_group_collections" ? [["مجموعة", "LYD", id === "sabaa" ? 100 : 50, 10, 20, 0]] : [["قيمة", 40]],
      ...(key === "receivables" ? { audit: { checks: [{ currency: "LYD", calculatedTotal: 40 }] } } : {}) };
    return { text: `تقرير ${id}`, source: "ERPNext", document,
      ...(key === "customer_group_collections" ? { interactionContext: { branch_id: id, from_date: "2026-12-01", as_of: "2026-12-23", groups: [{ group: "مجموعة", currency: "LYD" }] } } : {}) };
  };
  return { ...module.exports, sessions, runs, savedGroups, run };
}
const ids = ["holding", "gr", "enbaak", "tameer", "ain_zara", "wadi_al_rabee", "sabaa"];
const commandsFor = key => ids.map(id => ({ phrase: `${key}-${id}`, report_key: key, branch_id: id, enabled: true }));
const makeUser = (key, allowedIds) => ({ name: "مدير", enabled: true, branch_id: "holding", allowed_commands: allowedIds.map(id => `${key}-${id}`) });

test("numeric branch reply selects the original report, not a new report", async () => {
  const x = setup(), commands = commandsFor("receivables"), user = makeUser("receivables", ids);
  const menu = await x.handleBranchDialogue("+218900000001", "2", user, commands, true, x.run);
  assert.match(menu.text, /11\. جميع فروع طرابلس/); assert.match(menu.text, /12\. جميع فروع مصراتة/);
  const report = await x.handleBranchDialogue("+218900000001", "7", user, commands, true, x.run);
  assert.equal(report.reportKey, "receivables"); assert.equal(report.branch, "sabaa");
  assert.equal(x.runs[0].request, "2"); assert.equal(x.sessions.size, 0);
  assert.equal(await x.handleBranchDialogue("+218900000001", "0", user, commands, true, x.run), null);
});
test("regional report is partial when a branch fails and drilldown is scoped", async () => {
  const x = setup(), commands = commandsFor("customer_group_collections"), user = makeUser("customer_group_collections", ids);
  await x.handleBranchDialogue("+218900000001", "10 شهر 11", user, commands, true, x.run);
  const report = await x.handleBranchDialogue("+218900000001", "11", user, commands, true, x.run);
  assert.match(report.text, /تقرير غير مكتمل/); assert.match(report.text, /وادي الربيع/);
  assert.match(report.text, /المبيعات LYD: 150.*جزئي/);
  assert.equal(report.document.rows.length, 3); assert.equal(report.document.retryPermissions.length, 3);
  assert(x.runs.every(item => item.request === "10 شهر 11"));
  const menu = await x.handleBranchDialogue("+218900000001", "تفصيل", user, commands, true, x.run);
  assert.match(menu.text, /تفاصيل السبعة/);
  const detail = await x.handleBranchDialogue("+218900000001", "تفاصيل السبعة", user, commands, true, x.run);
  assert.equal(detail.branch, "sabaa"); assert.match(detail.text, /تفاصيل 1/); assert.equal(x.savedGroups[0].branch_id, "sabaa");
  const wrong = await x.handleBranchDialogue("+218900000001", "تفاصيل انباك", user, commands, true, x.run);
  assert.match(wrong.text, /ليس ضمن/);
  assert.equal(await x.handleBranchDialogue("+218900000001", "تفاصيل 1", user, commands, true, x.run), null);
});
test("permission checks hide region and prevent data fetching after a grant is removed", async () => {
  const x = setup(), commands = commandsFor("receivables");
  const limited = makeUser("receivables", ["sabaa", "ain_zara"]);
  const menu = await x.handleBranchDialogue("+218900000001", "2", limited, commands, true, x.run);
  assert.doesNotMatch(menu.text, /11\. جميع فروع طرابلس/);
  const denied = await x.handleBranchDialogue("+218900000001", "11", limited, commands, true, x.run);
  assert.match(denied.text, /غير متاح/); assert.equal(x.runs.length, 0);
  const revoked = makeUser("receivables", []);
  const revokedResult = await x.handleBranchDialogue("+218900000001", "7", revoked, commands, true, x.run);
  assert.match(revokedResult.text, /غير متاح/); assert.equal(x.runs.length, 0);
});
test("sessions belong to the sender and processing choices are not executed twice", async () => {
  const x = setup(), commands = commandsFor("receivables"), user = makeUser("receivables", ids);
  await x.handleBranchDialogue("+218900000001", "2", user, commands, true, x.run);
  const other = await x.handleBranchDialogue("+218900000002", "11", user, commands, true, x.run);
  assert.match(other.text, /رقم التقرير أولًا/); assert.equal(x.runs.length, 0);
  x.sessions.get("+218900000001").state = "processing";
  const busy = await x.handleBranchDialogue("+218900000001", "7", user, commands, true, x.run);
  assert.match(busy.text, /جار/); assert.equal(x.runs.length, 0);
});
