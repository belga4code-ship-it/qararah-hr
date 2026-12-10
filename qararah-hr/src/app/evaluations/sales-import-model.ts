import { toWesternDigits } from "@/lib/digits";

export type SalesFileKind = "invoices" | "customers" | "ledger" | "size_entries";
export type SalesImportRecord =
  | { kind: "invoice"; id: string; date: string | null; docstatus: number | null; status: string; group: string; amount: number | null; file: string }
  | { kind: "customer"; name: string; group: string; created: string | null; file: string }
  | { kind: "ledger"; customer: string; paid: number | null; periodStart: string | null; periodEnd: string | null; file: string }
  | { kind: "size"; id: string; customer: string; date: string | null; docstatus: number | null; status: string; file: string };

export type SalesFileSummary = { name: string; kind: SalesFileKind; rows: number; issues: number; period: string };
export type SalesPreviewData = { records: SalesImportRecord[]; files: SalesFileSummary[]; issues: string[]; groups: string[] };

export function cleanCell(value: unknown): string {
  if (value == null) return "";
  const raw = value instanceof Date ? value.toISOString() : String(value);
  return toWesternDigits(raw).replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ");
}

export function normalizeSalesText(value: unknown): string {
  return cleanCell(value).normalize("NFKD").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").toLocaleLowerCase("ar");
}

export function parseSalesNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const text = cleanCell(value).replace(/[٬,\s]/g, "").replace(/[٫]/g, ".");
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function parseSalesDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86_400_000);
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }
  const text = cleanCell(value);
  const iso = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const dmy = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return null;
}

export function detectSalesSheet(sheet: unknown[][]): { kind: SalesFileKind; headerIndex: number; headers: string[] } | null {
  for (let headerIndex = 0; headerIndex < Math.min(sheet.length, 30); headerIndex++) {
    const headers = (sheet[headerIndex] ?? []).map(normalizeSalesText);
    const has = (...names: string[]) => names.some((name) => headers.includes(normalizeSalesText(name)));
    if (has("docstatus") && has("هوية شخصية", "رقم") && has("مجموعة العميل") && has("التاريخ", "posting_date") && has("المجموع الإجمالي", "المجموع الكلي (العملات شركة)")) return { kind: "invoices", headerIndex, headers };
    if (has("اسم العميل") && has("مجموعة العميل") && has("creation")) return { kind: "customers", headerIndex, headers };
    if (has("عميل") && has("المبلغ المدفوع") && has("الرصيد الختامي")) return { kind: "ledger", headerIndex, headers };
    if (has("docstatus") && has("هوية شخصية", "رقم") && has("QR Tracking Stage") && has("العميل")) return { kind: "size_entries", headerIndex, headers };
  }
  return null;
}

function readColumn(headers: string[], row: unknown[], ...names: string[]): unknown {
  const index = headers.findIndex((header) => names.some((name) => header === normalizeSalesText(name)));
  return index >= 0 ? row[index] : null;
}

function parsePeriodFromName(fileName: string) {
  const dates = [...fileName.matchAll(/(20\d{2})[-_](\d{2})[-_](\d{2})/g)].map((match) => `${match[1]}-${match[2]}-${match[3]}`);
  return { start: dates[0] ?? null, end: dates[1] ?? dates[0] ?? null };
}

export function parseSalesSheet(fileName: string, sheet: unknown[][]): { kind: SalesFileKind; records: SalesImportRecord[]; summary: SalesFileSummary; issues: string[]; groups: string[] } {
  const detected = detectSalesSheet(sheet);
  if (!detected) throw new Error("لم أتعرف على نوع الملف. المطلوب: تقرير فواتير المبيعات، العملاء، كشف ملخص الديون، أو إدخال المقاسات.");
  const { kind, headerIndex, headers } = detected;
  const rows = sheet.slice(headerIndex + 1).filter((row) => row.some((cell) => cleanCell(cell) !== ""));
  const period = parsePeriodFromName(fileName);
  const periodLabel = period.start && period.end ? `${period.start} إلى ${period.end}` : "الفترة غير واضحة من اسم الملف";
  const issues: string[] = [];
  const records: SalesImportRecord[] = [];
  rows.forEach((row, index) => {
    const line = headerIndex + index + 2;
    if (kind === "invoices") {
      const id = cleanCell(readColumn(headers, row, "هوية شخصية", "رقم"));
      const group = cleanCell(readColumn(headers, row, "مجموعة العميل"));
      const statusCode = parseSalesNumber(readColumn(headers, row, "docstatus"));
      const amount = parseSalesNumber(readColumn(headers, row, "المجموع الكلي (العملات شركة)", "المجموع الإجمالي"));
      const status = cleanCell(readColumn(headers, row, "الحالة"));
      const date = parseSalesDate(readColumn(headers, row, "التاريخ", "posting_date"));
      if (!id || statusCode === null || amount === null || !date) { issues.push(`صف ${line}: رقم الفاتورة أو تاريخها أو حالتها أو قيمتها غير مكتملة.`); return; }
      records.push({ kind: "invoice", id, group, docstatus: statusCode, status, amount, date, file: fileName });
      return;
    }
    if (kind === "customers") {
      const name = cleanCell(readColumn(headers, row, "اسم العميل"));
      const group = cleanCell(readColumn(headers, row, "مجموعة العميل"));
      const created = parseSalesDate(readColumn(headers, row, "creation"));
      if (!name || !group) { issues.push(`صف ${line}: اسم العميل أو مجموعته غير مكتمل.`); return; }
      records.push({ kind: "customer", name, group, created, file: fileName });
      return;
    }
    if (kind === "ledger") {
      const customer = cleanCell(readColumn(headers, row, "عميل"));
      const paid = parseSalesNumber(readColumn(headers, row, "المبلغ المدفوع"));
      if (!customer || paid === null) { issues.push(`صف ${line}: العميل أو المبلغ المدفوع غير مقروء.`); return; }
      records.push({ kind: "ledger", customer, paid, periodStart: period.start, periodEnd: period.end, file: fileName });
      return;
    }
    const id = cleanCell(readColumn(headers, row, "هوية شخصية", "رقم"));
    const customer = cleanCell(readColumn(headers, row, "العميل"));
    const docstatus = parseSalesNumber(readColumn(headers, row, "docstatus"));
    if (!id || !customer || docstatus === null) { issues.push(`صف ${line}: رقم إدخال المقاسات أو العميل أو الحالة غير مكتمل.`); return; }
    records.push({ kind: "size", id, customer, docstatus, date: parseSalesDate(readColumn(headers, row, "تاريخ الترحيل")), status: cleanCell(readColumn(headers, row, "QR Tracking Stage") || readColumn(headers, row, "الحالة")), file: fileName });
  });
  const groupSet = new Set<string>();
  records.forEach((record) => { if (record.kind === "invoice" || record.kind === "customer") if (record.group) groupSet.add(record.group); });
  return { kind, records, summary: { name: fileName, kind, rows: records.length, issues: issues.length, period: periodLabel }, issues, groups: [...groupSet].sort((a, b) => a.localeCompare(b, "ar")) };
}
