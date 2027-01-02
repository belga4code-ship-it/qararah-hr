import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(file, mocks, env, fetch, clock = Date) {
  const code = ts.transpileModule(readFileSync("src/lib/" + file + ".ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("exports", "require", "process", "fetch", "Date", code)(
    exports,
    (key) => {
      if (key === "server-only") return {};
      assert.ok(Object.hasOwn(mocks, key), key);
      return mocks[key];
    },
    { env },
    fetch,
    clock,
  );
  return exports;
}

test("factory lookup recovers after DNS failure without a five minute negative cache", async () => {
  let now = 1000, calls = 0;
  const sales = load("erpnext-sales", { "./erpnext-connection-store": {} }, {
    ERPNEXT_MAIN_API_KEY: "test", ERPNEXT_MAIN_API_SECRET: "test",
  }, async () => {
    if (++calls === 1) throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    return Response.json({ data: [{ name: "مصنع قرارة مصراتة" }] });
  }, { now: () => now });
  const name = async () => (await sales.branchConnections()).find((c) => c.id === "misrata_cut").company;
  assert.equal(await name(), "مصنع قرارة مصراته");
  now += 4000;
  await name();
  assert.equal(calls, 1);
  now += 1500;
  assert.deepEqual(await Promise.all([name(), name()]), ["مصنع قرارة مصراتة", "مصنع قرارة مصراتة"]);
  now += 60000;
  await name();
  assert.equal(calls, 2);
});

for (const saved of [false, true]) {
  test(
    "Misrata factories share only main credentials and select distinct companies " +
      (saved ? "(stored)" : "(env)"),
    async () => {
      const server = saved ? "https://saved.garrara.ly" : "https://erp.garrara.ly";
      const env = {
        ERPNEXT_MAIN_API_KEY: "main-key",
        ERPNEXT_MAIN_API_SECRET: "main-secret",
        SUPABASE_SECRET_KEY: saved ? "fixture" : "",
      };
      const store = {
        readStoredErpConnections: async () => [
          {
            branch_id: "gr",
            company: "GR",
            server_url: server,
            updated_at: "now",
            encrypted_api_key: "saved-key",
            encrypted_api_secret: "saved-secret",
          },
        ],
        decryptErpCredential: (value, id) => {
          assert.equal(id, "gr");
          return value;
        },
      };
      const companies = ["مصنع قرارة مصراتة", "مصنع قرارة مصراته الجديد"];
      const filters = [];
      const requests = [];
      let lookups = 0;
      const fetch = async (url, options) => {
        requests.push([url.origin, options.headers.Authorization]);
        if (url.pathname === "/api/resource/Company") {
          lookups++;
          return Response.json({ data: companies.map((name) => ({ name })) });
        }
        if (url.pathname.startsWith("/api/resource/Company/")) {
          const name = decodeURIComponent(url.pathname.split("/").pop());
          return Response.json({ data: { name, default_currency: "LYD" } });
        }
        filters.push(JSON.parse(url.searchParams.get("filters")));
        return Response.json({ message: { columns: [], result: [] } });
      };
      const sales = load("erpnext-sales", { "./erpnext-connection-store": store }, env, fetch);
      const stock = load("erpnext-stock", { "./erpnext-sales": sales }, env, fetch);
      const sync = load(
        "erp-report-sync",
        {
          "./erpnext-sales": sales,
          "./erpnext-stock": stock,
          "./qararah-exchange": {},
        },
        env,
        fetch,
      );
      const [list] = await Promise.all([sales.salesConnections(), sales.branchConnections()]);
      assert.equal(new Set(list.map((b) => b.id)).size, 9);
      assert.ok(list.every((b) => !("key" in b) && !("secret" in b)));
      for (const branch of ["misrata_cut", "misrata_cut_new"]) {
        assert.equal((await sync.checkErpSyncConnection(branch)).branch, branch);
        await sales.fetchSalesReport({
          branch,
          from: "2026-12-01",
          to: "2026-12-28",
          group: "Customer",
          measure: "Value",
        });
      }
      assert.deepEqual(
        filters.map((f) => f.company),
        companies,
      );
      assert.ok(filters.every((f) => f.show_aggregate_value_from_subsidiary_companies === 0));
      assert.equal(lookups, 1);
      for (const request of requests)
        assert.deepEqual(request, [server, saved ? "token saved-key:saved-secret" : "token main-key:main-secret"]);
      assert.equal(sales.isSalesBranch("misrata_cut_invalid"), false);
    },
  );
}

test("Missing factory access cannot pass the sync check using the main company", async () => {
  const env = { ERPNEXT_MAIN_API_KEY: "main-key", ERPNEXT_MAIN_API_SECRET: "main-secret" };
  const fetch = async (url) =>
    url.pathname === "/api/resource/Company"
      ? new Response(null, { status: 403 })
      : Response.json({ data: { name: "GR", default_currency: "LYD" } });
  const sales = load("erpnext-sales", { "./erpnext-connection-store": {} }, env, fetch);
  const stock = load("erpnext-stock", { "./erpnext-sales": sales }, env, fetch);
  const sync = load(
    "erp-report-sync",
    {
      "./erpnext-sales": sales,
      "./erpnext-stock": stock,
      "./qararah-exchange": {},
    },
    env,
    fetch,
  );
  await assert.rejects(sync.checkErpSyncConnection("misrata_cut"), /اسم شركة المصنع/);
});
