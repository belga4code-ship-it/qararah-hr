import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";

test("retrying a detail PDF requires the same sender and current report permission", async () => {
  const phrase = "تحصيل مجموعات العملاء السبعة";
  const command = { phrase, branch_id: "sabaa", report_key: "customer_group_collections", enabled: true };
  const second = { phrase: "تحصيل مجموعات العملاء انباك", branch_id: "enbaak", report_key: "customer_group_collections", enabled: true };
  const snapshot = { id: "pdf-1", command_text: phrase, report_payload: { key: "customer_group_details" } };
  let user = { enabled: true, branch_id: "sabaa", allowed_commands: [] }, claims = 0; const checks = [];
  const query = table => {
    let updating = false; const c = {};
    c.select = () => c; c.eq = (...args) => { checks.push([table, ...args]); return c; }; c.gt = () => c;
    c.or = () => c; c.order = () => c; c.limit = () => c; c.update = () => { updating = true; return c; };
    c.maybeSingle = async () => table === "whatsapp_report_users" ? { data: user, error: null } :
      updating ? (claims++, { data: { id: snapshot.id }, error: null }) : { data: snapshot, error: null };
    if (table === "whatsapp_report_commands") c.then = resolve => resolve({ data: [command, second], error: null });
    return c;
  };
  const mocks = { "server-only": {}, "@/lib/supabase/admin": { createAdminClient: () => ({ from: query }) }, "@/lib/whatsapp-report-policy": policy };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-pdf-retry.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} }; new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  assert.equal(await module.exports.claimPdfRetry("+218900000000"), null); assert.equal(claims, 0);
  user = { ...user, allowed_commands: [phrase] };
  const result = await module.exports.claimPdfRetry("+218900000000");
  assert.equal(result.id, "pdf-1"); assert.equal(claims, 1);
  assert(checks.some(item => item[0] === "whatsapp_pdf_retries" && item[1] === "sender" && item[2] === "+218900000000"));
  snapshot.report_payload.retryPermissions = [phrase, second.phrase];
  user = { ...user, branch_id: "holding", allowed_commands: [phrase] };
  assert.equal(await module.exports.claimPdfRetry("+218900000000"), null); assert.equal(claims, 1);
  user.allowed_commands.push(second.phrase);
  assert.equal((await module.exports.claimPdfRetry("+218900000000")).id, "pdf-1"); assert.equal(claims, 2);
});
