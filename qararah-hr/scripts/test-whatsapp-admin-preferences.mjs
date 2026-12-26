import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";

test("preferences default off and favorite slots are private and unique per phone", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create table whatsapp_report_users (phone text);
      insert into whatsapp_report_users values ('a');`);
    const sql = readFileSync("supabase/migrations/20261226090000_whatsapp_preferences.sql", "utf8");
    await db.exec(sql);
    await db.exec(sql);
    assert.deepEqual((await db.query("select greet_summary from whatsapp_report_users")).rows, [{ greet_summary: false }]);
    const access = await db.query(`select relrowsecurity as rls,
      has_table_privilege('anon', oid, 'select,insert,update,delete') as anon,
      has_table_privilege('authenticated', oid, 'select,insert,update,delete') as authenticated
      from pg_class where oid = 'whatsapp_favorites'::regclass`);
    assert.deepEqual(access.rows, [{ rls: true, anon: false, authenticated: false }]);
    await db.exec(`set role service_role;
      insert into whatsapp_favorites values ('a',1,'One','{}'),('a',8,'Eight','{}'),('b',1,'One','{}');
      update whatsapp_favorites set label='New' where phone='a' and slot=1;
      delete from whatsapp_favorites where phone='b';`);
    assert.equal((await db.query("select * from whatsapp_favorites")).rows.length, 2);
    for (const slot of [0, 9, 1])
      await assert.rejects(db.exec(`insert into whatsapp_favorites values ('a',${slot},'test','{}')`),
        { code: slot === 1 ? "23505" : "23514" });
  } finally { await db.close(); }
});

const phone = "+218910000001";
function setup() {
  const user = { phone, enabled: true, branch_id: "holding", allowed_commands: [], greet_summary: false };
  const command = { report_key: "sales_center", branch_id: "gr", enabled: true, phrase: "Sales GR" };
  const tables = {
    whatsapp_report_users: [user],
    whatsapp_report_commands: [command],
    whatsapp_favorites: [{ phone, slot: 1 }, { phone, slot: 2 }, { phone: "+218910000002", slot: 1 }],
  };
  let admin = true;
  const db = { from(table) {
    let rows = tables[table], changes, remove = false;
    return {
      select() { return this; },
      update(values) { changes = values; return this; },
      delete() { remove = true; return this; },
      eq(key, value) { rows = rows.filter(r => r[key] === value); return this; },
      overlaps(key, values) { rows = rows.filter(r => values.some(v => r[key].includes(v))); return this; },
      single() { return { data: rows[0] }; },
      maybeSingle() { if (rows[0]) Object.assign(rows[0], changes); return this.single(); },
      then(resolve) {
        if (remove) tables[table] = tables[table].filter(r => !rows.includes(r));
        if (changes) rows.forEach(r => Object.assign(r, changes));
        resolve({ data: rows });
      },
    };
  }};
  const mocks = {
    "@/lib/qararah-report-access": { qararahReportUser: () => admin },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-report-policy": policy,
    "@/lib/whatsapp-reports": policy,
  };
  const route = {};
  const source = readFileSync("src/app/api/whatsapp-reports/admin/route.ts", "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  new Function("exports", "require", outputText)(route, key => mocks[key]);
  const post = async body => (await route.POST(new Request("https://example.invalid", { method: "POST", body: JSON.stringify({ phone, ...body }) }))).status;
  return { post, user, command, tables, signOut: () => { admin = false; } };
}

test("only explicit holding opt-in with current sales access succeeds", async () => {
  const { user, command, post } = setup();
  const toggle = enabled => post({ action: "greet_summary", enabled });
  assert.equal(await toggle("true"), 400);
  assert.equal(await toggle(true), 403);
  user.allowed_commands.push(command.phrase);
  user.branch_id = "gr";
  assert.equal(await toggle(true), 403);
  user.branch_id = "holding";
  command.enabled = false;
  assert.equal(await toggle(true), 403);
  command.enabled = true;
  assert.equal(user.greet_summary, false);
  assert.equal(await toggle(true), 200);
  assert.equal(user.greet_summary, true);
  assert.equal(await post({ action: "permissions", report_key: "sales_center", branch_id: "gr", enabled: false }), 200);
  assert.equal(user.greet_summary, false);
});

test("only an admin can remove a favorite and only the selected phone and slot change", async () => {
  const { post, tables, signOut } = setup();
  const remove = slot => post({ action: "remove_favorite", slot });
  for (const slot of [0, 9, 1.5, "1"]) assert.equal(await remove(slot), 400);
  assert.equal(await remove(1), 200);
  signOut();
  assert.equal(await remove(2), 403);
  assert.deepEqual(tables.whatsapp_favorites, [{ phone, slot: 2 }, { phone: "+218910000002", slot: 1 }]);
});
