import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

test("365 reader must match both the login and active employee, with SELECT only", async () => {
  const db = new PGlite();
  const tables = ["qararah365_report_cache", "qararah365_inventory_reports", "qararah365_exchange_rates"];
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns int language sql as $$ select current_setting('test.uid')::int $$;
      create table auth.users(id int primary key, email text);
      create table profiles(id int primary key, employee_id int);
      create table employees(id int primary key, employee_number text, status text);
      insert into auth.users values (1,'esaa@qararah.test'),(2,'other@qararah.test');
      insert into profiles values (1,10);
      insert into employees values (10,'HR-EMP-FK-2005','active');
      set test.uid = '1';
    `);
    for (const table of tables) await db.exec(`
      create table ${table}(id int);
      insert into ${table} values (1);
      alter table ${table} enable row level security;
      grant all on ${table} to authenticated;
    `);
    await db.exec(await readFile("supabase/migrations/20261223120000_qararah365_esaa_reader.sql", "utf8"));
    await db.exec("set role authenticated");
    for (const table of tables) {
      assert.deepEqual((await db.query(`select * from ${table}`)).rows, [{id: 1}]);
      await assert.rejects(db.exec(`insert into ${table} values (2)`), { code: "42501" });
      assert.equal((await db.query(`update ${table} set id=2 returning id`)).rows.length, 0);
      assert.equal((await db.query(`delete from ${table} returning id`)).rows.length, 0);
    }
    for (const change of [
      "update employees set status='suspended'",
      "update employees set status='active',employee_number='wrong'",
      "update employees set employee_number='HR-EMP-FK-2005'; update profiles set id=2; set test.uid='2'",
      "set test.uid='1'",
    ]) {
      await db.exec(`reset role; ${change}; set role authenticated`);
      for (const table of tables) assert.equal((await db.query(`select * from ${table}`)).rows.length, 0);
    }
    await db.exec("set role anon");
    await assert.rejects(db.query("select is_qararah365_reader()"), {code: "42501"});
  } finally {
    await db.close();
  }
});
