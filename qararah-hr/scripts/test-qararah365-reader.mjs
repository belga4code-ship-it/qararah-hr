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
      create function auth.uid() returns uuid language sql as $$ select md5(current_setting('test.uid'))::uuid $$;
      create table auth.users(id uuid primary key, email text);
      create table profiles(id uuid primary key, employee_id uuid);
      create table employees(id uuid primary key, employee_number text, status text);
      insert into auth.users values (md5('1')::uuid,'esaa@qararah.test'),(md5('2')::uuid,'other@qararah.test'),
        (md5('3')::uuid,'reader@qararah.test');
      insert into profiles values (md5('1')::uuid,md5('10')::uuid),(md5('3')::uuid,md5('30')::uuid);
      insert into employees values (md5('10')::uuid,'HR-EMP-FK-2005','active'),(md5('30')::uuid,'TEST-30','active');
      set test.uid = '1';
    `);
    for (const table of tables) await db.exec(`
      create table ${table}(id int);
      insert into ${table} values (1);
      alter table ${table} enable row level security;
      grant all on ${table} to authenticated;
    `);
    await db.exec(await readFile("supabase/migrations/20261223120000_qararah365_esaa_reader.sql", "utf8"));
    await db.exec(await readFile("supabase/migrations/20261227140000_qararah365_linked_readers.sql", "utf8"));
    await db.exec("set test.uid='3'; set role authenticated");
    await assert.rejects(db.exec("select * from qararah365_report_readers"), { code: "42501" });
    const grant = "insert into qararah365_report_readers values (md5('3')::uuid,md5('30')::uuid,'reader@qararah.test','TEST-30')";
    await assert.rejects(db.exec(grant), { code: "42501" });
    const reader = async () => (await db.query("select is_qararah365_reader() as allowed")).rows[0].allowed;
    assert.equal(await reader(), false);
    await db.exec("reset role; " + grant);
    for (const change of [
      "update employees set status='suspended'",
      "update employees set employee_number='different'",
      "update profiles set employee_id=md5('10')::uuid",
      "update auth.users set email='other@qararah.test'",
    ]) {
      await db.exec("begin; " + change + "; set local role authenticated");
      assert.equal(await reader(), false);
      await db.exec("rollback");
    }
    await db.exec("set role authenticated");
    for (const uid of ["3", "1"]) {
      await db.exec("set test.uid='" + uid + "'");
      assert.equal(await reader(), true);
      for (const table of tables) {
        assert.deepEqual((await db.query(`select * from ${table}`)).rows, [{id: 1}]);
        await assert.rejects(db.exec(`insert into ${table} values (2)`), { code: "42501" });
        assert.equal((await db.query(`update ${table} set id=2 returning id`)).rows.length, 0);
        assert.equal((await db.query(`delete from ${table} returning id`)).rows.length, 0);
      }
    }
    for (const change of [
      "update employees set status='suspended'",
      "update employees set status='active',employee_number='wrong'",
      "update employees set employee_number='HR-EMP-FK-2005'; update profiles set id=md5('2')::uuid where id=md5('1')::uuid; set test.uid='2'",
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
