import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import ExcelJS from "exceljs";

const output = path.join(process.cwd(), "tmp", "whatsapp-report-file-check");
mkdirSync(output, { recursive: true });
const compile = (input, name) => {
  const source = readFileSync(path.join(process.cwd(), "src", "lib", input), "utf8")
    .replaceAll('from "./whatsapp-report-export"', 'from "./export.mjs"');
  const result = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const file = path.join(output, name);
  writeFileSync(file, result.outputText);
  return file;
};
compile("whatsapp-report-export.ts", "export.mjs");
const generator = compile("whatsapp-report-files.tsx", "generator.mjs");
const { createReportFiles } = await import(pathToFileURL(generator).href);
const report = { key: "stagnant_stock", branchId: "sabaa", title: "الأصناف الراكدة",
  branch: "السبعة", period: "2026-06-20 — 2026-12-20", source: "ERPNext",
  updatedAt: "2026-12-20T10:00:00Z", summary: ["عدد الأصناف: 2"],
  columns: ["الصنف", "الرمز", "الكمية", "الوحدة"],
  rows: [["رخام أبيض", "MARBLE-1", 42, "قطعة"], ["سيراميك", "TILE-2", 11, "متر مربع"]],
  notes: ["بيانات تجريبية لاختبار تنسيق الملف فقط."] };
const files = await createReportFiles(report);
assert.equal(files.pdf.bytes.subarray(0, 4).toString(), "%PDF");
assert.equal(files.excel.bytes.subarray(0, 2).toString(), "PK");
const workbook = new ExcelJS.Workbook();
await workbook.xlsx.load(files.excel.bytes);
const sheet = workbook.getWorksheet("التقرير");
assert(sheet);
assert(sheet.getCell("A1").value === "الأصناف الراكدة");
assert([...sheet.getColumn(1).values].includes("رخام أبيض"));
assert([...sheet.getColumn(3).values].includes(42));
writeFileSync(path.join(output, "sample.pdf"), files.pdf.bytes);
writeFileSync(path.join(output, "sample.xlsx"), files.excel.bytes);
console.log(JSON.stringify({ pdfBytes: files.pdf.bytes.length, excelBytes: files.excel.bytes.length,
  pdfPath: path.join(output, "sample.pdf"), excelPath: path.join(output, "sample.xlsx") }));
