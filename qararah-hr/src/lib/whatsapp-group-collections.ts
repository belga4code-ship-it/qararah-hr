import type { CustomerGroupCollectionsReport } from "./erpnext-group-collections";
import type { ReportExport } from "./whatsapp-report-export";

const whole = (value: number) => Math.trunc(value);
const amount = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(whole(value));
export function formatGroupCollections(report: CustomerGroupCollectionsReport, from: string) {
  const title = "مبيعات وتحصيل ومديونية مجموعات العملاء";
  const lines = [`📊 ${title} — ${report.branch}`, `الفترة: ${from} إلى ${report.asOf}`];
  if (!report.rows.length) lines.push("لا توجد مجموعات ظاهرة في هذه الفترة.");
  for (const row of report.rows) {
    const receipts = row.totalCashReceived === null ? "غير متاح" : amount(row.totalCashReceived);
    lines.push(`\n• ${row.group} (${row.currency})`, `المبيعات المفوترة: ${amount(row.totalInvoiced)}`,
      `إيصالات القبض: ${receipts}`, `المديونية المتبقية: ${amount(row.closingDebt)}`,
      ...(row.closingCredit > 0.01 ? [`رصيد دائن منفصل: ${amount(row.closingCredit)}`] : []));
  }
  lines.push("الأرقام معروضة بدون كسور، بحذف الجزء العشري. المديونية حتى نهاية الفترة وتشمل أرصدة قديمة. إيصالات القبض قد تشمل دفعات مقدمة.");
  if (!report.receiptsAvailable) lines.push("تنبيه: إيصالات القبض غير متاحة؛ التحصيل غير محسوب.");
  if (report.warnings.length) lines.push("تنبيهات: " + report.warnings.join(" ؛ "));
  lines.push(`المصدر: ERPNext · تحديث: ${report.fetchedAt}`);
  const document: ReportExport = { key: "customer_group_collections", branchId: report.branchId,
    title, branch: report.branch, period: `${from} — ${report.asOf}`, source: "ERPNext", updatedAt: report.fetchedAt,
    summary: [`المجموعات والعملات: ${report.rows.length}`, report.receiptsAvailable ? "التحصيل من إيصالات القبض المعتمدة." : "إيصالات القبض غير متاحة؛ التحصيل غير محسوب."],
    columns: ["مجموعة العميل", "العملة", "المبيعات المفوترة", "إيصالات القبض", "المديونية المتبقية", "رصيد دائن منفصل"],
    rows: report.rows.map(row => [row.group, row.currency, whole(row.totalInvoiced),
      row.totalCashReceived === null ? null : whole(row.totalCashReceived), whole(row.closingDebt), whole(row.closingCredit)]),
    notes: ["الأرقام معروضة بدون كسور، بحذف الجزء العشري؛ القيم الأصلية محفوظة في النظام.",
      "المديونية حتى نهاية الفترة وتشمل أرصدة سابقة. الدائن منفصل عن ديون العملاء الآخرين.",
      "التحصيل من إيصالات القبض وقد يشمل دفعات مقدمة. لا تجمع العملات المختلفة.",
      "المجموعات حسب دليل العملاء الحالي. راجع المحاسبين لمطابقة الأرقام.", ...report.warnings] };
  return { text: lines.join("\n"), source: "ERPNext", document };
}
