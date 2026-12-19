import assert from "node:assert/strict";
import test from "node:test";
import { allowedReportCommands, canRunCommand, helpMenu, isHelpCommand, isNumericReportCommand,
  normalizeCommand, normalizePhone, resolveReportCommand, topDebtorsByCurrency } from "../src/lib/whatsapp-report-policy.ts";

const command = { phrase: "تقرير مدير فرع السبعة", branch_id: "sabaa", enabled: true };
test("unregistered and wrong-branch numbers cannot request a report", () => {
  assert.equal(canRunCommand(null, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "enbaak", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: false, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), false);
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [] }, command), false);
});
test("debt ranking returns twenty positive customers per currency without mixing totals", () => {
  const rows = Array.from({ length: 25 }, (_, index) => ({ name: `عميل ${index}`, currency: "LYD", balance: index + 1 }));
  rows.push({ name: "عميل دولار", currency: "USD", balance: 50 }, { name: "رصيد دائن", currency: "LYD", balance: -10 });
  const groups = topDebtorsByCurrency(rows);
  assert.equal(groups.get("LYD")?.count, 25);
  assert.equal(groups.get("LYD")?.total, 325);
  assert.equal(groups.get("LYD")?.top.length, 20);
  assert.equal(groups.get("LYD")?.top[0].balance, 25);
  assert.equal(groups.get("USD")?.total, 50);
});
test("numbered menu stays within the sender's branch and grants", () => {
  const commands = [
    { phrase: "مخزون السبعة", report_key: "stock", branch_id: "sabaa", enabled: true },
    { phrase: "مديونية السبعة", report_key: "receivables", branch_id: "sabaa", enabled: true },
    { phrase: "مديونية انباك", report_key: "receivables", branch_id: "enbaak", enabled: true },
  ];
  const user = { enabled: true, branch_id: "sabaa", allowed_commands: ["مخزون السبعة", "مديونية السبعة"] };
  assert.equal(isNumericReportCommand("2 السبعة"), true);
  assert.equal(resolveReportCommand(user, "1", commands)?.phrase, "مخزون السبعة");
  assert.equal(resolveReportCommand(user, "2", commands)?.phrase, "مديونية السبعة");
  assert.equal(canRunCommand(user, resolveReportCommand(user, "2 انباك", commands)), false);
  assert.equal(resolveReportCommand(user, "1 انباك", commands), null);
  assert.match(helpMenu(user, commands), /2\. المديونية/);
  assert.doesNotMatch(helpMenu(user, commands), /انباك/);
  assert.equal(resolveReportCommand(null, "2", commands), null);
});
test("only the granted branch command works", () => {
  assert.equal(canRunCommand({ enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase] }, command), true);
  assert.equal(normalizePhone("218912345678"), "+218912345678");
  assert.equal(normalizePhone("0912345678"), "");
  assert.equal(normalizeCommand("  تَقرير   مدير فرع السبعة "), command.phrase);
});
test("help lists only permitted reports and prefers the shorter alias", () => {
  const user = { enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase, "تقرير السبعة"] };
  const commands = [
    { ...command, report_key: "branch_manager" },
    { phrase: "تقرير السبعة", branch_id: "sabaa", report_key: "branch_manager", enabled: true },
    { phrase: "تقرير انباك", branch_id: "enbaak", report_key: "branch_manager", enabled: true },
  ];
  assert.equal(isHelpCommand(" مُسَاعَدَة "), true);
  assert.deepEqual(allowedReportCommands(user, commands), ["تقرير السبعة"]);
  assert.deepEqual(allowedReportCommands(null, commands), []);
});
