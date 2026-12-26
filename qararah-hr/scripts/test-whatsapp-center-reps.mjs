import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const ts = createRequire(process.cwd() + "/package.json")("typescript");
const { outputText } = ts.transpileModule(readFileSync("src/lib/whatsapp-center-reps.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const branches = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({ id, name: id.toUpperCase() }));
const calls = [];
const mocks = {
  "server-only": {},
  "./erpnext-sales": { branchConnections: async () => branches },
  "./whatsapp-report-export": { formatWhatsAppNumber: String },
  "./erp-reps": {
    repReport: async ({ id }, month, end, signal) => {
      calls.push(id);
      assert.equal(month, "2026-02");
      assert.equal(end, "2026-02-15");
      assert.ok(signal instanceof AbortSignal);
      const a = id === "a";
      return {
        currency: id === "c" ? "USD" : id === "d" ? null : "LYD",
        audit: { linked: 1, count: 1 },
        warnings: [],
        priorAvailable: !a,
        reps: [
          {
            person: "Sam",
            sales: a ? 12 : 20,
            profit: a ? -1 : null,
            paid: a ? 4 : id === "c" ? 25 : id === "f" ? null : 3,
            ledgerPaid: id === "e" ? 3 : id === "g" ? 3.25 : 19,
            prior: 1,
            growth: a ? null : -10,
            due: 40,
            discount: 0,
            count: 1,
            fresh: null,
            target: 100,
            achievement: 12,
            customers: a ? 2 : 1,
            returns: 0,
            returnCount: 0,
          },
        ],
      };
    },
  },
};
const api = {};
new Function("exports", "require", outputText)(api, (name) => {
  assert.ok(Object.hasOwn(mocks, name));
  return mocks[name];
});
const run = (metric, detail, ids = ["a", "b", "a"]) =>
  api.centerReps(ids, "2026-02-01", "2026-02-15", metric, detail);
test("orders each metric and omits missing scores from chart", async () => {
  for (const [metric, expected] of Object.entries({
    sales: [20, 12],
    profit: [-1],
    collections: [4, 3],
    growth: [-10],
    customers: [2, 1],
  })) {
    const result = await run(metric);
    assert.deepEqual(
      result.chart.map((v) => v.value),
      expected,
    );
    assert.equal(result.rows.length, 2);
    assert.equal(result.rows[0].length, result.columns.length);
    assert.ok(result.summary.some((line) => line.startsWith("1. Sam")));
  }
  assert.deepEqual(calls, Array(5).fill(["a", "b"]).flat());
});
test("isolates currencies and resolves a numbered card to one branch", async () => {
  const ids = ["a", "c"];
  const result = await run("sales", undefined, ids);
  assert.equal(result.chart, undefined);
  assert.deepEqual(
    result.rows.map((r) => r[3]),
    ["LYD", "USD"],
  );
  const card = await run("sales", 2, ids);
  assert.equal(card.branchId, "c");
  assert.deepEqual(card.rows, [result.rows[1]]);
  assert.ok(card.summary.some(s => s.includes("السداد المحاسبي") && s.includes("19")));
  assert.equal((await run("sales", 1, ids)).rows[0][9], null);
  assert.equal((await run("sales", undefined, ["d"])).chart, undefined);
  await assert.rejects(run("sales", 3, ids));
});
test("explains the difference between receipts and ledger payments on a representative card", async () => {
  const note = (card) => card.summary.find((line) => line.startsWith("بلغ التحصيل"));
  assert.match(note(await run("collections", 1, ["a"])), /4 LYD بسندات قبض معتمدة، ويزيد عنه السداد المحاسبي بمقدار 15 LYD/);
  assert.match(note(await run("collections", 1, ["c"])), /25 USD بسندات قبض معتمدة، ويقل عنه السداد المحاسبي بمقدار 6 USD/);
  assert.match(note(await run("collections", 1, ["g"])), /بأقل من 1 LYD/);
  for (const id of ["d", "e", "f"])
    assert.equal(note(await run("collections", 1, [id])), undefined);
  assert.equal(note(await run("collections", undefined, ["a"])), undefined);
});
test("rejects unsupported periods before fetching", async () => {
  const before = calls.length;
  for (const end of ["2026-02-29", "2026-03-01"])
    await assert.rejects(api.centerReps(["a"], "2026-02-01", end, "sales"));
  await assert.rejects(api.centerReps(["a"], "2026-02-02", "2026-02-15", "sales"));
  assert.equal(calls.length, before);
});
