import assert from "node:assert/strict";
import test from "node:test";
import { canRunCommand, normalizeCommand, normalizePhone } from "../src/lib/whatsapp-report-policy.ts";

const command = { phrase: "تقرير مدير فرع السبعة", branch_id: "sabaa", enabled: true };
test("unregistered and wrong-branch numbers cannot request a report", () => {
  assert.equal(canRunCommand(null, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "enbaak", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: false, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [] }, command), false);
});
test("only the granted branch command works", () => {
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), true);
  assert.equal(normalizePhone("218912345678"), "+218912345678");
  assert.equal(normalizePhone("0912345678"), "");
  assert.equal(normalizeCommand("  تَقرير   مدير فرع السبعة "), command.phrase);
});
