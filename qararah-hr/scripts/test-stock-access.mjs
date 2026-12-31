import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as crypto from "node:crypto";

function load(file, modules) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const out = {};
  new Function("exports", "require", outputText)(out, key => modules[key]);
  return out;
}

function fixture({ id = "branch", active = true, granted = true, reader = false } = {}) {
  const db = {
    auth: { getUser: async () => ({ data: { user: id ? { id } : null } }) },
    rpc: async () => ({ data: reader }),
    from(table) {
      const checks = {};
      return {
        select(fields) { checks.fields = fields; return this; },
        eq(field, value) { checks[field] = value; return this; },
        contains(field, value) { checks[field] = value; return this; },
        async maybeSingle() {
          if (table === "qararah365_report_cache") return { data: null };
          assert.equal(table, "profiles");
          assert.deepEqual(checks, { fields: "id,employees!profiles_employee_id_fkey!inner(status)",
            id, additional_permissions: ["qararah365.stock"], "employees.status": "active" });
          return { data: active && granted ? { id } : null };
        },
      };
    },
  };
  const access = load("src/lib/qararah-report-access.ts", {
    "@/lib/supabase/server": { createClient: async () => db },
  });
  const cache = load("src/lib/qararah-report-cache.ts", {
    "@/lib/qararah-report-access": access, "node:crypto": crypto,
  });
  const { GET } = load("src/app/api/qararah365/stock/route.ts", {
    "@/lib/qararah-report-access": access, "@/lib/qararah-report-cache": cache,
    "@/lib/erpnext-stock": { fetchStock: async (branch, report) => ({ branch, report }) },
    "@/lib/erpnext-sales": { fetchSalesReport: async filters => filters },
  });
  return { ...access, ...cache, get: params => GET(new Request("https://example.org/stock?" + params)) };
}

test("stock-only access includes all branches, reports and velocity but no general or management access", async () => {
  const api = fixture();
  for (const branch of ["holding", "gr", "enbaak", "tameer", "ain_zara", "sabaa", "wadi_al_rabee"]) {
    for (const report of ["Stock Balance", "Stock Ageing", "Stock Ledger"]) {
      const result = await (await api.get(new URLSearchParams({ branch, report }))).json();
      assert.equal(result.branch, branch);
      assert.equal(result.report, report);
    }
  }
  const velocity = await (await api.get("mode=velocity&branch=sabaa")).json();
  assert.equal(velocity.measure, "Quantity");
  assert.equal(await api.qararahReportReader(), null);
  assert.equal(await api.qararahReportUser(), null);
  await assert.rejects(api.cachedQararahReport("debts:123", false, async () => ({})), /غير مصرح/);
});

test("missing login, revoked permission and inactive link are denied, existing readers keep access", async () => {
  for (const settings of [{ id: null }, { active: false }, { granted: false }]) {
    const api = fixture(settings);
    assert.equal(await api.qararahStockReader(), null);
    assert.equal((await api.get("branch=gr")).status, 403);
    assert.equal((await api.get("mode=velocity")).status, 403);
  }
  const reader = fixture({ reader: true, granted: false });
  assert.equal((await reader.qararahStockReader()).canManage, false);
  assert.equal((await fixture({ id: reader.QARARAH_REPORT_VIEWER_ID }).qararahStockReader()).canManage, true);
});
