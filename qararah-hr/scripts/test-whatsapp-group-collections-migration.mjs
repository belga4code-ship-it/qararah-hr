import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("migration only grants collections for each branch with both existing permissions", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table public.whatsapp_report_commands (phrase text primary key, report_key text, branch_id text, enabled boolean, format text,
      constraint whatsapp_report_commands_report_key_check check (report_key in ('customer_group_sales','receivables')));
      create table public.whatsapp_report_users (id int, branch_id text, enabled boolean, allowed_commands text[]);
      insert into public.whatsapp_report_commands values
        ('sales-s','customer_group_sales','sabaa',true,'text'), ('debt-s','receivables','sabaa',true,'text'),
        ('sales-e','customer_group_sales','enbaak',true,'text'), ('debt-e','receivables','enbaak',true,'text');
      insert into public.whatsapp_report_users values
        (1,'holding',true,array['sales-s','debt-s','sales-e']),
        (2,'sabaa',true,array['sales-s','debt-s']), (3,'sabaa',true,array['sales-s']),
        (4,'sabaa',false,array['sales-s','debt-s']), (5,'sabaa',true,array[]::text[]);`);
    const sql = await readFile(new URL("../supabase/migrations/20261223084942_whatsapp_customer_group_collections.sql", import.meta.url), "utf8");
    await db.exec(sql);
    const { rows } = await db.query("select id, allowed_commands from public.whatsapp_report_users order by id");
    assert.ok(rows[0].allowed_commands.includes("تحصيل مجموعات العملاء السبعة"));
    assert.ok(!rows[0].allowed_commands.includes("تحصيل مجموعات العملاء انباك"));
    assert.ok(rows[1].allowed_commands.includes("تحصيل مجموعات العملاء السبعة"));
    assert.ok(!rows[2].allowed_commands.includes("تحصيل مجموعات العملاء السبعة"));
    assert.ok(!rows[3].allowed_commands.includes("تحصيل مجموعات العملاء السبعة"));
    assert.deepEqual(rows[4].allowed_commands, []);
  } finally { await db.close(); }
});
