import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("one existing enabled holding owner, atomic grants and full deactivation", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table whatsapp_report_users (
        phone text primary key, branch_id text, enabled boolean, greet_summary boolean default false,
        allowed_commands text[] default '{}'
      );
      create table whatsapp_report_commands (phrase text, branch_id text, enabled boolean);
      insert into whatsapp_report_users(phone,branch_id,enabled) values
        ('one','holding',true),('two','holding',true),('local','gr',true),('inactive','holding',false);
      insert into whatsapp_report_commands values
        ('finance','gr',true),('sales','sabaa',true),('attendance','holding',true),('off','gr',false);
      grant select,update on whatsapp_report_users to service_role;
      grant select on whatsapp_report_commands to service_role;
    `);
    const sql = readFileSync("supabase/migrations/20261227090000_whatsapp_owner_mode.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql);
    assert.equal((await db.query("select * from whatsapp_report_users where owner_mode is not false")).rows.length, 0);
    const toggle = async (phone, enabled) => (await db.query(
      "select set_whatsapp_report_owner($1,$2) as changed", [phone, enabled])).rows[0].changed;
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`set role ${role}`);
      await assert.rejects(toggle("one", true), { code: "42501" });
      await db.exec("reset role");
    }
    await db.exec("set role service_role");
    for (const phone of ["missing", "local", "inactive"]) assert.equal(await toggle(phone, true), false);
    assert.equal(await toggle("one", true), true);
    await db.exec("reset role");
    const displaySql = readFileSync("supabase/migrations/20261227110000_whatsapp_simplified_reports.sql", "utf8");
    await db.exec(displaySql);
    await db.exec(displaySql);
    assert.equal((await db.query("select * from whatsapp_report_users where simplified_reports is not false")).rows.length, 0);
    await db.exec("set role service_role");
    await db.exec("update whatsapp_report_users set simplified_reports = true where phone='two'");
    assert.deepEqual((await db.query("select owner_mode, allowed_commands from whatsapp_report_users where phone='two'")).rows,
      [{ owner_mode: false, allowed_commands: [] }]);
    assert.equal(await toggle("one", true), false);
    await assert.rejects(toggle("two", true), { code: "23505" });
    await assert.rejects(db.exec("update whatsapp_report_users set branch_id='gr' where phone='one'"), { code: "23514" });
    const state = async () => (await db.query(`select owner_mode,enabled,greet_summary,allowed_commands
      from whatsapp_report_users where phone='one'`)).rows[0];
    assert.deepEqual(await state(), { owner_mode: true, enabled: true, greet_summary: true,
      allowed_commands: ["attendance", "finance", "sales"] });
    assert.equal(await toggle("two", false), false);
    assert.equal(await toggle("one", false), true);
    assert.deepEqual(await state(), { owner_mode: false, enabled: false, greet_summary: false, allowed_commands: [] });
    assert.equal(await toggle("one", true), false);
    assert.equal(await toggle("two", true), true);
  } finally { await db.close(); }
});
