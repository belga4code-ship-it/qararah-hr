import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";
import ts from "typescript";
import ExcelJS from "exceljs";

// Compile just the two local modules, without starting Next or loading application settings.
const dir = mkdtempSync(".report-chart-");
async function loadRenderer() {
  try {
    for (const file of ["whatsapp-report-export.ts", "whatsapp-report-files.tsx"]) {
      const source = readFileSync(`src/lib/${file}`, "utf8")
        .replaceAll('"./whatsapp-report-export"', '"./whatsapp-report-export.mjs"');
      const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
        module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
      } });
      writeFileSync(`${dir}/${file.replace(/\.tsx?$/, ".mjs")}`, outputText);
    }
    return await import(pathToFileURL(`${dir}/whatsapp-report-files.mjs`).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const { createReportFiles, createPdfReportFile } = await loadRenderer();
const report = { key: "center_sales", branchId: "demo", title: "مبيعات المراكز",
  branch: "الفرع التجريبي", period: "2026-01-01 — 2026-01-31", source: "بيانات تجريبية",
  updatedAt: "2026-02-01T10:00:00Z", summary: ["صافي المبيعات حسب المركز"],
  columns: ["المركز", "الصافي"], rows: [["المركز الرئيسي", 12000], ["المركز الغربي", -6000]] };
const chart = [12000.8, -6000.9, 0, 9300, -3200, 4300, 2300, 1000, 999999].map((value, i) =>
  ({ label: ["المركز الرئيسي", "المركز الغربي", "المركز الجنوبي", "مركز\n" + "المبيعات ".repeat(200),
    "W".repeat(500), "المركز الشرقي", "  ", "مركز المدينة", "الأخير"][i], value }));
const { pdf, excel } = await createReportFiles({ ...report, chart });
assert.equal(pdf.fileName, "qararah-center_sales-demo-2026-02-01.pdf");
assert.equal(pdf.bytes.subarray(0, 4).toString(), "%PDF");
const workbook = new ExcelJS.Workbook();
await workbook.xlsx.load(excel.bytes);
const baseline = await createReportFiles(report);
const plainBook = new ExcelJS.Workbook();
await plainBook.xlsx.load(baseline.excel.bytes);
assert.deepEqual(workbook.worksheets[0].getSheetValues(), plainBook.worksheets[0].getSheetValues());

// Inspect the actual drawing commands, ignoring PDF timestamps and document IDs.
function drawing(bytes) {
  const source = bytes.toString("latin1");
  assert.equal(source.match(/\/Type \/Page\b/g)?.length, 1);
  const id = /\/Contents (\d+) 0 R/.exec(source)[1];
  const stream = source.split(`\n${id} 0 obj\n`)[1].split("stream\n")[1].split("\nendstream")[0];
  return inflateSync(Buffer.from(stream, "latin1")).toString();
}
const render = async chart => drawing((await createPdfReportFile({ ...report, chart })).bytes);
const plain = drawing(baseline.pdf.bytes);
assert.equal(await render([]), plain);
assert.equal(await render([{ label: "غير صالح", value: NaN }, { label: "", value: Infinity }]), plain);
const mixed = drawing(pdf.bytes);
assert.notEqual(mixed, plain);
const fills = rgb => mixed.split(rgb.map(channel => channel / 255).join(" ") + " scn").length - 1;
assert.equal(fills([237, 243, 243]), 8); // One track per visible item, including zero.
assert.equal(fills([181, 72, 50]), 4); // Two negative bars and their signed amounts.
assert.equal(await render(chart.slice(0, 8).concat({ label: "أخير", value: -1 })), mixed);
for (const value of [0, -0.5, -200, 200, Number.MAX_VALUE]) {
  const commands = await render([{ label: "المركز", value }]);
  assert.doesNotMatch(commands, /NaN|Infinity/);
  assert.notEqual(commands, plain);
}
console.log("Offline Arabic report chart checks passed.");
