import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { canRunCommand, helpMenu, isNumericReportCommand, parseAttendanceCommand, parseAttendanceRequest, resolveReportCommand, splitWhatsAppText } from "../src/lib/whatsapp-report-policy.ts";

test("attendance command requires an explicit management permission", () => {
  const command = { phrase: "حضور اليوم", report_key: "attendance_today", branch_id: "holding", enabled: true };
  const manager = { enabled: true, branch_id: "holding", allowed_commands: [command.phrase] };
  const branch = { enabled: true, branch_id: "sabaa", allowed_commands: [command.phrase] };
  assert.equal(isNumericReportCommand("0"), true);
  assert.equal(isNumericReportCommand("٠"), true);
  assert.equal(resolveReportCommand(manager, "٠", [command]), command);
  assert.equal(resolveReportCommand(manager, "0 16 9", [command]), command);
  assert.equal(isNumericReportCommand("٠ ١٦ ٩"), true);
  assert.equal(resolveReportCommand(manager, "0", [command]), command);
  assert.equal(canRunCommand(manager, command), true);
  assert.equal(canRunCommand({ ...manager, allowed_commands: [] }, command), false);
  assert.equal(canRunCommand(branch, command), false);
  assert.equal(resolveReportCommand(branch, "0", [command]), null);
  assert.match(helpMenu(manager, [command]), /0\. حضور اليوم/);
  assert.doesNotMatch(helpMenu(branch, [command]), /حضور اليوم/);
});

test("attendance date supports current day, day in month and day in a chosen month", () => {
  assert.equal(parseAttendanceCommand("0", "2026-12-22"), "2026-12-22");
  assert.equal(parseAttendanceCommand("0 16", "2026-12-22"), "2026-12-16");
  assert.equal(parseAttendanceCommand("٠ ١٦ ٩", "2026-12-22"), "2026-09-16");
  assert.equal(parseAttendanceCommand("حضور اليوم", "2026-12-22"), "2026-12-22");
  for (const phrase of ["0 0", "0 32", "0 30 2", "0 23", "0 4 13", "0 abc", "0 1 1 2025"])
    assert.throws(() => parseAttendanceCommand(phrase, "2026-12-22"));
  assert.throws(() => parseAttendanceCommand("0 1 12", "2026-09-22"));
  assert.equal(parseAttendanceCommand("0 29 2", "2024-03-01"), "2024-02-29");
});

test("migration grants only existing management-wide recipients and is repeatable", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create table whatsapp_report_commands (phrase text unique, report_key text, branch_id text, enabled boolean, format text,
        constraint whatsapp_report_commands_report_key_check check (report_key = 'branch_comparison'));
      create table whatsapp_report_users (enabled boolean, branch_id text, allowed_commands text[]);
      insert into whatsapp_report_users values
        (true, 'holding', array['مقارنة الفروع']),
        (false, 'holding', array['مقارنة الفروع']),
        (true, 'sabaa', array['مقارنة الفروع']),
        (true, 'holding', array['تقرير آخر']);
    `);
    const migration = readFileSync(new URL("../supabase/migrations/20261222205901_whatsapp_attendance_today.sql", import.meta.url), "utf8");
    await db.exec(migration);
    await db.exec(migration);
    const rows = await db.query("select enabled, branch_id, allowed_commands from whatsapp_report_users order by array_length(allowed_commands,1) desc, branch_id");
    assert.equal(rows.rows.filter(row => row.allowed_commands.includes("حضور اليوم")).length, 1);
    assert.equal(rows.rows.find(row => row.allowed_commands.includes("حضور اليوم")).branch_id, "holding");
  } finally { await db.close(); }
});

test("long reports retain all lines when split into WhatsApp messages", () => {
  const original = Array.from({ length: 200 }, (_, i) => `موظف ${i} متأخر`).join("\n");
  const chunks = splitWhatsAppText(original, 150);
  assert(chunks.length > 1);
  assert(chunks.every(chunk => chunk.length <= 150));
  assert.equal(chunks.join("\n"), original);
});

test("attendance distinguishes uploaded branches, missing punches, lateness and approved leave", async () => {
  const fixtures = {
    employees: [
      { id: "late", full_name: "موظف متأخر", employee_number: "1", branch_id: "a", hired_on: null, status: "active" },
      { id: "absent", full_name: "موظف غائب", employee_number: "2", branch_id: "a", hired_on: null, status: "active" },
      { id: "leave", full_name: "موظف بإجازة", employee_number: "3", branch_id: "a", hired_on: null, status: "active" },
      { id: "no-punch", full_name: "موظف بلا بصمة", employee_number: "4", branch_id: "b", hired_on: null, status: "active" },
    ],
    branches: [{ id: "a", name: "فرع أ", is_active: true }, { id: "b", name: "فرع ب", is_active: true },
      { id: "c", name: "فرع ج", is_active: true }],
    attendance_records: [
      { employee_id: "late", branch_id: "a", import_id: "import-a", first_in: "09:35:00", status: "present" },
      { employee_id: "absent", branch_id: "a", first_in: null, status: "absent" },
      { employee_id: "leave", branch_id: "a", first_in: null, status: "absent" },
    ],
    branch_work_schedules: [{ branch_id: "a", start_time: "09:00:00" }, { branch_id: "b", start_time: "09:00:00" }],
    hr_events: [{ employee_id: "leave", effective_date: "2026-12-22", end_date: null }],
    attendance_imports: [{ id: "import-a", branch_id: "a", imported_at: "2026-12-22T08:00:00Z" }],
  };
  const calls = [];
  const query = name => {
    const chain = {};
    for (const method of ["select", "eq", "order", "lte", "gte", "or"]) chain[method] = (...args) => {
      calls.push({ name, method, args });
      return chain;
    };
    chain.range = async (start, end) => ({ data: fixtures[name].slice(start, end + 1), error: null });
    chain.then = (resolve, reject) => Promise.resolve({ data: fixtures[name], error: null }).then(resolve, reject);
    return chain;
  };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-attendance.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  const dependencies = {
    "server-only": {},
    "@/lib/supabase/admin": { createAdminClient: () => ({ from: query }) },
    "@/lib/qararah-exchange": { tripoliDate: () => "2026-12-22" },
  };
  new Function("module", "exports", "require", code)(module, module.exports, name => dependencies[name]);
  const menu = await module.exports.attendanceOptionsMenu();
  assert.match(menu, /0 فرع السبعة 16 9/);
  assert.match(menu, /فرع أ/);
  const result = await module.exports.buildTodayAttendanceReport();
  assert.match(result.text, /المتأخرون: 1 \| غياب مسجل: 1 \| بلا بصمة: 1/);
  assert.match(result.text, /موظف متأخر \(1\).*20 دقيقة/);
  assert.match(result.text, /موظف غائب \(2\)/);
  assert.match(result.text, /لم يُرفع تقرير اليوم لهذا الفرع/);
  assert.match(result.text, /موظف بلا بصمة \(4\)/);
  assert.match(result.text, /فرع ج: لا يوجد موظفون نشطون/);
  assert.doesNotMatch(result.text, /موظف بإجازة/);
  calls.length = 0;
  const oneBranch = await module.exports.buildTodayAttendanceReport("2026-12-22", "فرع ب");
  assert.match(oneBranch.text, /حضور 2026-12-22 — فرع ب/);
  assert.match(oneBranch.text, /موظف بلا بصمة/);
  assert.doesNotMatch(oneBranch.text, /موظف متأخر|فرع أ/);
  await assert.rejects(module.exports.buildTodayAttendanceReport("2026-12-22", "فرع غير موجود"), /اسم فرع الحضور غير واضح/);
  const earlier = await module.exports.buildTodayAttendanceReport("2026-12-16");
  assert.match(earlier.text, /حضور 2026-12-16/);
  assert.match(earlier.text, /لم يُرفع تقرير يغطي 2026-12-16/);
  assert(calls.some(call => call.name === "attendance_records" && call.method === "eq" &&
    call.args[0] === "attendance_date" && call.args[1] === "2026-12-16"));
  assert(calls.some(call => call.name === "attendance_imports" && call.method === "gte" &&
    call.args[0] === "imported_at" && call.args[1].startsWith("2026-12-16")));
  assert(!calls.some(call => call.name === "attendance_imports" && call.method === "lte" &&
    call.args[0] === "imported_at"));
});

test("attendance options parse exact branch and preserve day and month syntax", () => {
  assert.equal(parseAttendanceRequest("0 خيارات", "2026-12-22").menu, true);
  assert.deepEqual(parseAttendanceRequest("٠ فرع السبعة ١٦ ٩", "2026-12-22"), { menu: false, date: "2026-09-16", branchName: "السبعة" });
  assert.deepEqual(parseAttendanceRequest("0 فرع عين زارة", "2026-12-22"), { menu: false, date: "2026-12-22", branchName: "عين زارة" });
  assert.equal(parseAttendanceRequest("0 16 9", "2026-12-22").date, "2026-09-16");
  assert.throws(() => parseAttendanceRequest("0 فرع 16", "2026-12-22"));
  assert.throws(() => parseAttendanceRequest("0 فرع السبعة 16 9 1", "2026-12-22"));
});
