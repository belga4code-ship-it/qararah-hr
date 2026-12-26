import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as interaction from "../src/lib/whatsapp-group-interaction.ts";
import * as groups from "../src/lib/whatsapp-group-collections.ts";
import * as metrics from "../src/lib/whatsapp-report-metrics.ts";
import { createRequire } from "node:module";
const nativeRequire = createRequire(import.meta.url);

test("interaction rechecks sender, current command permission and branch before ERP fetch", async () => {
  const phrase = "تحصيل مجموعات العملاء السبعة";
  const command = { phrase, report_key: "customer_group_collections", branch_id: "sabaa", enabled: true };
  let user = { name: "مدير", branch_id: "holding", enabled: true, allowed_commands: [] };
  let context = { sender: "+218900000000", command_phrase: phrase, branch_id: "sabaa", from_date: "2026-12-01", as_of: "2026-12-12",
    groups: [{ group: "أ", currency: "LYD" }], expires_at: "2099-01-01T00:00:00Z" };
  let lookups = 0, lastSender = "", savedContext = null;
  const db = { from: table => ({ select: () => ({ eq: () => table === "whatsapp_report_users" ?
    { maybeSingle: async () => ({ data: user, error: null }) } : Promise.resolve({ data: [command], error: null }) }) }) };
  const data = { branch: "السبعة", branchId: "sabaa", asOf: "2026-12-12", fetchedAt: "2026-12-12T12:00:00Z", receiptsAvailable: true, rows: [{ group: "أ", currency: "LYD", totalInvoiced: 20, totalCashReceived: 5, closingDebt: 10, closingCredit: 0 }], customerDetails: [{ group: "أ", currency: "LYD", code: "A", name: "عميل",
    invoiced: 20.5, cashReceived: 5, closingDebt: 10, closingCredit: 0 }], warnings: [] };
  const mocks = {
    "@/lib/whatsapp-centers": {handleCenter: async () => null},
    "@/lib/whatsapp-center-input": {centerInput: s => s, legacyRequests: new Map()},
    "@/lib/whatsapp-catalog-policy": { isCatalogRequest: () => false },
    "server-only": {}, "node:crypto": nativeRequire("node:crypto"),
    "@/lib/supabase/admin": { createAdminClient: () => db }, "@/lib/whatsapp-report-policy": policy,
    "@/lib/whatsapp-branch-dialogue": { handleBranchDialogue: async () => null },
    "@/lib/whatsapp-branch-dialogue-store": { cancelBranchDialogue: async () => {} },
    "@/lib/whatsapp-group-interaction": interaction, "@/lib/whatsapp-group-collections": groups,
    "@/lib/whatsapp-report-metrics": metrics, "@/lib/qararah-exchange": { tripoliDate: () => "2026-12-12" },
    "@/lib/whatsapp-group-context": { readGroupContext: async sender => { lastSender = sender; return context; }, saveGroupContext: async value => { savedContext = value; return true; } },
    "@/lib/erpnext-group-collections": { fetchCustomerGroupCollections: async () => { lookups++; return data; } },
    "@/lib/whatsapp-report-export": { formatWhatsAppNumber: String },
  };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-reports.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  const original = process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED;
  process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = "true";
  try {
    const denied = await module.exports.evaluateReportRequest("+218900000000", "تفاصيل 1");
    assert.equal(denied.status, "denied"); assert.equal(lookups, 0);
    assert.equal(lastSender, "+218900000000");
    user = { ...user, allowed_commands: [phrase] };
    const allowed = await module.exports.evaluateReportRequest("+218900000000", "تفاصيل 1");
    assert.equal(allowed.status, "success"); assert.equal(lookups, 1); assert.match(allowed.text, /PDF/);
    assert.equal(allowed.retryCommand, phrase); assert.deepEqual(allowed.document.formats, ["pdf"]);
    assert.equal(allowed.document.rows[0][0], "عميل");
    context = { ...context, branch_id: "enbaak" };
    const wrongBranch = await module.exports.evaluateReportRequest("+218900000000", "تفاصيل 1");
    assert.equal(wrongBranch.status, "denied"); assert.equal(lookups, 1);
    context = { ...context, branch_id: "sabaa" };
    const preview = await module.exports.evaluateReportRequest("+218900000000", "10 السبعة");
    assert.equal(preview.status, "success"); assert.equal(savedContext, null);
    const report = await module.exports.evaluateReportRequest("+218900000000", "10 السبعة", { saveInteraction: true });
    assert.equal(report.status, "success"); assert.match(report.text, /تفاصيل 1/);
    assert.equal(savedContext.sender, "+218900000000"); assert.equal(savedContext.branch_id, "sabaa");
    assert.deepEqual(savedContext.groups, [{ group: "أ", currency: "LYD" }]);
  } finally {
    if (original === undefined) delete process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED;
    else process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED = original;
  }
});
