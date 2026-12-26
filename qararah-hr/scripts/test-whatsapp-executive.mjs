import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as sales from "../src/lib/sales-command.ts";

const today = "2026-03-18";
const { outputText } = ts.transpileModule(readFileSync("src/lib/whatsapp-executive.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

async function dashboard(rows, repIds = [], reps = null) {
  const calls = [];
  const ids = rows.map(row => row[0]);
  const report = {
    columns: ["الفرع", "العملة", "صافي المبيعات", "الصافي السابق", "النمو", "المقبوضات"],
    rows, summary: [], notes: ["history"], chart: [{ label: "A", value: 80 }],
    sections: [{
      columns: ["الفرع", "العملة", "الصنف", "صافي المبيعات"],
      rows: [["A", "LYD", "قلم", 15], ["A", "LYD", "كتاب", 35]],
    }],
  };
  const mocks = {
    "server-only": {},
    "./sales-command": sales,
    "./whatsapp-center-sales": { centerSales: async (...args) => { calls.push(args); return report; } },
    "./whatsapp-center-reps": { centerReps: async (...args) => {
      calls.push(args);
      if (!reps) throw Error("private upstream detail");
      return reps;
    } },
  };
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => mocks[name]);
  const result = await exports.executive(ids, repIds, today);
  const expected = [[ids, today, today]];
  if (repIds.length) expected.push([repIds, "2026-03-01", today, "sales"]);
  assert.deepEqual(calls, expected);
  assert.deepEqual(result.rows, rows);
  assert.deepEqual(result.notes, report.notes);
  assert.equal(result.period, today);
  return result;
}

const branch = ["A", "LYD", 80, 100, "-20%", 0];
test("today vs yesterday includes paired branches only and skips reps without access", async () => {
  const result = await dashboard([branch, ["B", "LYD", 120, null, null, null]]);
  const text = result.summary.join("\n");
  assert.match(text, /المبيعات 200 .*المقبوضات 0 \(1\/2\).*أمس -20% \(1\/2\)/);
  assert.match(text, /أعلى فرع.*B.*120 LYD/);
  assert.match(text, /كتاب.*A.*35 LYD/);
  assert.match(text, /A تراجع عن أمس.*A دون مقبوضات/);
  assert.match(text, /جزئية.*B/);
  assert.doesNotMatch(text, /مندوب|B دون مقبوضات/);
  assert.equal(result.chart[0].value, 80);
});

test("separate currencies, monthly rep leaders and no profit fields or unknown-currency rankings", async () => {
  const result = await dashboard([branch, ["B", "USD", 70, 0, null, 20], ["C", null, 700, 350, null, 1]],
    ["A", "B", "C"], {
      columns: ["الرقم", "المندوب", "الفرع", "العملة", "صافي المبيعات", "إجمالي الربح"],
      rows: [[1, "سالم", "A", "LYD", 300, 1234], [2, "علي", "B", "USD", 100, 50],
        [3, "خالد", "C", null, 999, 900]],
      notes: ["تنبيه داخلي"],
    });
  const text = result.summary.join("\n");
  assert.equal(result.chart, undefined);
  assert.match(text, /USD.*المبيعات 70 .*أمس —/);
  assert.match(text, /عملة غير معروفة.*700/);
  assert.match(text, /منذ بداية الشهر.*سالم.*300 LYD/);
  assert.match(text, /منذ بداية الشهر.*علي.*100 USD/);
  assert.match(text, /المندوبين جزئية/);
  assert.doesNotMatch(JSON.stringify(result), /خالد|ربح|1234|المبيعات 150|أعلى فرع بالمبيعات • C/);
});

test("rep outage preserves sales and does not expose upstream errors", async () => {
  const result = await dashboard([branch], ["A"]);
  assert.match(result.summary.join(" "), /المبيعات 80.*تعذر تحميل ترتيب المندوبين/);
  assert.doesNotMatch(JSON.stringify(result), /private upstream/);
});
