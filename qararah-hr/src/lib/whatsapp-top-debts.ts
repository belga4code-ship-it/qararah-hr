import type { CustomerGroupCollectionsReport } from "./erpnext-group-collections";
import type { ReportExport } from "./whatsapp-report-export";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const money = (n: number) => number.format(n);

export function topDebtReport(report: CustomerGroupCollectionsReport) {
  const title = "أعلى 20 مديونية";
  const period = report.year + "-01-01 — " + report.asOf;
  const ranked = report.rows.filter(row => Math.round(row.closingDebt * 1000) >= 1000000)
    .sort((a, b) => b.closingDebt - a.closingDebt).slice(0, 20);
  const summary = [`*${title} · ${report.branch}*`, period, "الحد الأدنى 1,000 بعملة الحساب"];
  const totals = [];
  for (const currency of new Set(report.rows.map(row => row.currency))) {
    const accounts = report.rows.filter(row => row.currency === currency);
    const selected = ranked.filter(row => row.currency === currency);
    const branch = accounts.reduce((sum, row) => sum + row.closingDebt, 0);
    const debt = selected.reduce((sum, row) => sum + row.closingDebt, 0);
    const noReceipts = selected.filter(row => row.totalCashReceived === 0).length;
    const unavailable = !report.receiptsAvailable || selected.some(row => row.totalCashReceived === null);
    const share = branch ? (100 * debt / branch).toFixed(1) + "%" : "—";
    summary.push(`\n*${currency}* · إجمالي دين الفرع ${money(branch)}`,
      `ديون القائمة ${money(debt)} · النسبة ${share}`,
      unavailable ? "إيصالات القبض غير متاحة" : `حسابات بالقائمة دون قبض منذ أول السنة · ${noReceipts}`);
    if (selected.length) totals.push(`${currency}   ·   ${money(debt)}`);
  }
  if (new Set(report.rows.map(row => row.currency)).size > 1) summary.push("الترتيب بالقيمة الرقمية دون تحويل العملات.");
  if (report.warnings.some(w => w.includes("لا يطابق"))) summary.push("تنبيه · راجع مطابقة الأرصدة بين الأشهر.");
  if (!ranked.length) return { text: summary.concat("لا توجد مديونيات تبلغ الحد المطلوب.").join("\n") };
  const document: ReportExport = {
    key: "top_customer_debts", branchId: report.branchId, branch: report.branch, title, period,
    updatedAt: report.fetchedAt, source: "ERPNext", formats: ["pdf"], summary: totals,
    columns: ["الزبون", "العملة", "دين البداية", "المشتريات", "المقبوض", "المتبقي"],
    rows: ranked.map(row => [row.group, row.currency, row.openingDebt, row.totalInvoiced,
      report.receiptsAvailable ? row.totalCashReceived : null, row.closingDebt]),
  };
  return { text: summary.join("\n"), document };
}
