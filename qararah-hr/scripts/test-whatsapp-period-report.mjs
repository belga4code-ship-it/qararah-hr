import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as dates from "../src/lib/sales-command.ts";

const source = readFileSync(new URL("../src/lib/whatsapp-period-report.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function setup() {
  const api = {}, calls = [];
  async function centerSales(ids, from, to, options) {
    calls.push([from, to, options]);
    const data = (key, sales, paid) => ({
      bills: new Map([[key, {sales, returns: 10}]]),
      receipts: paid === null ? null : new Map([[key, paid]]),
    });
    return ids.map(name => ({
      name, currency: name === "other" ? "USD" : "LYD",
      current: data(options.monthly ? from.slice(0,7) : from, 150, name === "partial" ? null : 0),
      prior: data(options.comparison?.from, 100, 40),
    }));
  }
  new Function("require", "exports",code)(key => key === "./sales-command" ? dates : {centerSales}, api);
  return {run:api.periodReport, calls};
}
test("owner comparisons respect Saturday, Thursday, leap years and shorter months", async () => {
  const {run,calls} = setup();
  for (const [mode, date, start, end, from, to] of [
    ["week","2025-01-03","2024-12-28","2025-01-02","2024-12-21","2024-12-26"],
    ["week","2025-01-05","2025-01-04","2025-01-05","2024-12-28","2024-12-29"],
    ["lastWeek","2025-01-04","2024-12-28","2025-01-02","2024-12-21","2024-12-26"],
    ["month","2024-03-31","2024-03-01","2024-03-31","2024-02-01","2024-02-29"],
    ["lastMonth","2027-01-02","2026-12-01","2026-12-31","2026-11-01","2026-11-30"],
    ["lastMonth","2025-01-01","2024-12-01","2024-12-31","2024-11-01","2024-11-30"],
    ["year","2024-02-29","2024-01-01","2024-02-29","2023-01-01","2023-02-28"],
  ]) {
    await run(["gr"],mode,date);
    assert.deepEqual(calls.at(-1),[start,end,{comparison:{from,to}}]);
  }
});
test("branch rows separate currencies, zero, missing receipts and actual comparisons",async()=>{
  const {run} = setup();
  const report=await run(["gr","partial","other"],"branches","2026-01-08");
  assert.deepEqual(report.rows[0],["gr","LYD",150,100,50,"50%",0,40,-40,"-100%",10,10]);
  assert.equal(report.rows[1][6],null);
  assert.equal(report.rows[2][1],"USD");
  assert.match(report.summary.join(" "),/بيانات جزئية/);
});
test("six months show chronological dates and mark the partial month", async()=>{
  const {run}=setup();
  const report=await run(["gr"],"six","2026-01-08");
  assert.equal(report.rows.length,6);
  assert.deepEqual(report.rows[0],["2025-08","LYD",150,0,10]);
  assert.equal(report.rows[5][0],"2026-01");
  assert.match(report.summary.join(" "),/الشهر الحالي/);
});
