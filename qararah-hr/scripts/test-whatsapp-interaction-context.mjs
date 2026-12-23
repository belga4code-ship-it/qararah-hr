import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

test("interactive context is private and time-limited", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role;");
    await db.exec(readFileSync(new URL("../supabase/migrations/20261223101706_whatsapp_interactive_context.sql", import.meta.url), "utf8"));
    const { rows } = await db.query(`select c.relrowsecurity as rls,
      has_table_privilege('anon', c.oid, 'select') as anonymous,
      has_table_privilege('authenticated', c.oid, 'select') as authenticated,
      has_table_privilege('service_role', c.oid, 'select') as service
      from pg_class c where c.oid='public.whatsapp_report_contexts'::regclass`);
    assert.deepEqual(rows[0], { rls: true, anonymous: false, authenticated: false, service: true });
  } finally { await db.close(); }
});
test("reading a saved context filters by sender and expiry", async () => {
  const filters = [];
  const chain = { select() { return this; }, eq(...args) { filters.push(["eq", ...args]); return this; },
    gt(...args) { filters.push(["gt", ...args]); return this; }, async maybeSingle() { return { data: null, error: null }; } };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-group-context.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, name => name === "@/lib/supabase/admin" ?
    { createAdminClient: () => ({ from: () => chain }) } : {});
  assert.equal(await module.exports.readGroupContext("+218900000000"), null);
  assert(filters.some(filter => filter[0] === "eq" && filter[1] === "sender" && filter[2] === "+218900000000"));
  assert(filters.some(filter => filter[0] === "gt" && filter[1] === "expires_at"));
});
