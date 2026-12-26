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
const exportModule = compile("whatsapp-report-export.ts", "export.mjs");
const { wholeReportNumber } = await import(pathToFileURL(exportModule).href);
assert.equal(wholeReportNumber(88.9), 88);
assert.equal(wholeReportNumber(-88.9), -88);
assert.equal(wholeReportNumber(-0.5), 0);
const generator = compile("whatsapp-report-files.tsx", "generator.mjs");
const { createReportFiles, createPdfReportFile, createExcelReportFile } = await import(pathToFileURL(generator).href);
const report = { key: "stagnant_stock", branchId: "sabaa", title: "الأصناف الراكدة",
  branch: "السبعة", period: "2026-06-20 — 2026-12-20", source: "ERPNext",
  updatedAt: "2026-12-20T10:00:00Z", summary: ["عدد الأصناف: 2"],
  columns: ["الصنف", "الرمز", "الكمية", "الوحدة"],
  rows: [["رخام أبيض", "MARBLE-1", 42.9, "قطعة"], ["سيراميك", "TILE-2", 11, "متر مربع"]],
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
assert(![...sheet.getColumn(3).values].includes(42.9));
const annual = { key: "customer_group_sales", branchId: "enbaak",
  title: "تحليل المبيعات حسب مجموعة العميل", branch: "انباك", period: "2026-01-01 — 2026-12-20",
  source: "ERPNext", updatedAt: "2026-12-20T10:00:00Z", summary: ["إجمالي المبيعات: 7,800"],
  columns: ["مجموعة العميل", "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو",
    "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر", "الإجمالي"],
  rows: Array.from({ length: 55 }, (_, index) => [`مجموعة ${index + 1}`, ...Array(12).fill(10), 120]),
  sections: [
    { title: "مديونية مجموعات العملاء", columns: ["مجموعة العميل", "المبيعات بعملة الشركة",
      "المديونية", "منها متأخر", "أرصدة دائنة", "عملة الذمم"],
      rows: [["مجموعة 1", 120.9, 30, null, 5, "LYD"]] },
    { title: "تفاصيل العملاء", columns: ["مجموعة العميل", "العميل", "رمز العميل",
      "المبيعات بعملة الشركة", "المديونية", "منها متأخر", "أرصدة دائنة", "عملة الذمم"],
      rows: Array.from({ length: 50 }, (_, index) => ["مجموعة 1", `عميل ${index + 1}`,
        `C${index + 1}`, 120, 30, null, 0, "LYD"]),
      pdfRows: [["مجموعة 1", "عميل 1", "C1", 120, 30, null, 0, "LYD"]],
      pdfNote: "باقي العملاء في Excel." },
  ],
  audit: { sourceReport: "ERPNext · Sales Analytics", method: "مجموع الشهور المباشرة لكل مجموعة",
    checks: [{ period: "2026-01", sourceTotal: 550.9, calculatedTotal: 550.7, difference: -0.2, currency: "LYD" }],
    notes: ["المطابقة مع المصدر تحتاج مراجعة محاسبية."] } };
const annualFiles = await createReportFiles(annual);
assert.equal(annualFiles.pdf.bytes.subarray(0, 4).toString(), "%PDF");
const annualBook = new ExcelJS.Workbook();
await annualBook.xlsx.load(annualFiles.excel.bytes);
assert(annualBook.getWorksheet("مراجعة الأرقام"));
assert.equal(annualBook.getWorksheet("مراجعة الأرقام").getCell("B5").value, 550);
assert.equal(annualBook.getWorksheet("مراجعة الأرقام").getCell("D5").value, "فرق أقل من 1");
assert.equal(annualBook.getWorksheet("مديونية مجموعات العملاء").getCell("D2").value, "");
assert.equal(annualBook.getWorksheet("مديونية مجموعات العملاء").getCell("B2").value, 120);
assert.equal(annualBook.getWorksheet("تفاصيل العملاء").rowCount, 51);
assert.equal(annualBook.getWorksheet("التقرير").getColumn(1).values.filter(value =>
  /^مجموعة \d+$/.test(String(value))).length, 55);
const collections = { ...report, key: "customer_group_collections", title: "تحصيل المجموعات",
  columns: ["المجموعة", "العملة", "المبيعات"], rows: [["أ", "LYD", 88]], notes: ["الأرقام بدون كسور"] };
const collectionsFiles = await createReportFiles(collections);
assert.equal(collectionsFiles.pdf.bytes.subarray(0, 4).toString(), "%PDF");
const collectionsBook = new ExcelJS.Workbook();
await collectionsBook.xlsx.load(collectionsFiles.excel.bytes);
const collectionsColumn = collectionsBook.getWorksheet("التقرير").getColumn(3);
const amountRow = collectionsColumn.values.findIndex(value => value === 88);
assert(amountRow > 0);
assert.equal(collectionsColumn.worksheet.getCell(amountRow, 3).numFmt, "#,##0;[Red](#,##0)");
const precise = await createExcelReportFile({
  ...collections, excelDecimalAmounts: true, rows: [["أ", "LYD", 88.125]],
  sections: [{ title: "الفروع", columns: ["الفرع", "المديونية"], rows: [["السبعة", 88.125]] }],
});
const preciseBook = new ExcelJS.Workbook();
await preciseBook.xlsx.load(precise.bytes);
assert(preciseBook.getWorksheet("التقرير").getColumn(3).values.includes(88.125));
assert.equal(preciseBook.getWorksheet("الفروع").getCell("B2").value, 88.125);
const detailReport = { ...collections, key: "customer_group_details", title: "تفاصيل العملاء", formats: ["pdf"],
  columns: ["العميل", "رمز العميل", "المبيعات", "التحصيل", "المديونية", "رصيد دائن"],
  rows: Array.from({ length: 230 }, (_, index) => [`عميل ${index + 1}`, `CUST${String(index + 1).padStart(4, "0")}`, 1000 - index, 1, 2, 0]) };
const detailPdf = await createPdfReportFile(detailReport);
assert.equal(detailPdf.bytes.subarray(0, 4).toString(), "%PDF");
writeFileSync(path.join(output, "details-many.pdf"), detailPdf.bytes);
writeFileSync(path.join(output, "annual-sample.pdf"), annualFiles.pdf.bytes);
writeFileSync(path.join(output, "annual-sample.xlsx"), annualFiles.excel.bytes);
writeFileSync(path.join(output, "sample.pdf"), files.pdf.bytes);
writeFileSync(path.join(output, "sample.xlsx"), files.excel.bytes);
console.log(JSON.stringify({ pdfBytes: files.pdf.bytes.length, excelBytes: files.excel.bytes.length,
  pdfPath: path.join(output, "sample.pdf"), excelPath: path.join(output, "sample.xlsx") }));
