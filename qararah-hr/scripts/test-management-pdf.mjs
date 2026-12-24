import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const cwd = process.cwd();
const directory = path.join(cwd, "tmp", "pdfs");
await mkdir(directory, { recursive: true });
const source = (await readFile(path.join(cwd, "src", "lib", "management-pdf.tsx"), "utf8"))
  .replace('import "server-only";', "");
const result = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext,
  jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } });
const moduleFile = path.join(directory, "management-pdf-test.mjs");
await writeFile(moduleFile, result.outputText);
const { renderManagementPdf } = await import(pathToFileURL(moduleFile).href);
const sections = ["فواتير البيع", "مجموعات المبيعات", "الأصناف", "المخزون", "الذمم المدينة", "الذمم الدائنة", "الربحية"]
  .map((label, index) => ({ key: String(index), label, status: "ready", source: "live",
    updatedAt: "2026-12-18T12:00:00Z", error: null }));
const example = { branch: "فرع تجريبي", from: "2026-12-01", to: "2026-12-18",
  generatedAt: "2026-12-18T12:00:00Z", sections, reconciliation: { status: "match", checkedAt: "2026-12-18T12:00:00Z" },
  kpis: [{ label: "مبيعات الفترة", value: "١٬٢٣٤٫٥٦", unit: "دينار ليبي" },
    { label: "الذمم المدينة · العملاء", value: "٥٠٠", unit: "دينار ليبي" },
    { label: "صافي الربح · ERPNext", value: "١٠٠", unit: "دينار ليبي" }],
  points: ["هذه أرقام مصطنعة لفحص ظهور النص العربي فقط.", "الملف التجريبي لا يحتوي على بيانات الشركة.", "تحليل المخزون المحفوظ مسودة."] ,
  tables: [{ title: "المبيعات حسب الصنف", headers: ["الصنف", "الكود", "القيمة", "الكمية"],
    rows: [["صنف تجريبي أول", "100001", "١٬٢٠٠", "١٠"], ["صنف تجريبي ثان", "400001", "٣٤٫٥٦", "٢"]] },
    { title: "الأرباح والخسائر حسب حسابات ERPNext", headers: ["الحساب أو الإجمالي", "قيمة الفترة", "العملة"],
      rows: [["صافي الربح", "١٠٠", "دينار ليبي"]] }],
};
for (const mode of ["summary", "full"]) {
  const pdf = await renderManagementPdf({ ...example, mode });
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  assert.ok(pdf.length > 5000);
  await writeFile(path.join(directory, `management-${mode}-synthetic.pdf`), pdf);
  process.stdout.write(`${mode}: ${pdf.length} bytes\n`);
}
