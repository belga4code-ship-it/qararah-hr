import { debtLeaders } from "./customer-debt-history";
import { summarizeGroupReconciliation } from "./customer-group-reconciliation";
import type { CustomerGroupCollectionsReport } from "./erpnext-group-collections";
import type { ReportExport } from "./whatsapp-report-export";

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const money = (n: number) => number.format(n);

export function topDebtReport(report: CustomerGroupCollectionsReport, limit: 20 | 100 = 20) {
  const title = "أعلى " + limit + " مديونية";
  const period = report.year + "-01-01 — " + report.asOf;
  const ranked = debtLeaders(report.rows, limit);
  const debts = ranked.map((row, index) => {
    const { lastPayment = null, lastPurchase = null } = report.history?.[index] ?? {};
    const days = lastPayment ? (Date.parse(report.asOf) - Date.parse(lastPayment)) / 86400000 : null;
    const movement = summarizeGroupReconciliation(row.months);
    const difference = report.receiptsAvailable && row.totalCashReceived !== null
      ? row.closingDebt - (row.openingDebt + row.totalInvoiced - row.totalCashReceived) : null;
    const receiptCount = report.receiptsAvailable && row.totalCashReceived !== null
      ? row.months.reduce((sum, month) => sum + month.receiptCount, 0) : null;
    return { invoiceCount: report.invoiceCounts?.[index] ?? null, receiptCount, lastPayment, lastPurchase, days, difference, openingCredit: row.openingCredit, closingCredit: row.closingCredit,
      paid: movement.ledgerPaid, returned: movement.returned, other: movement.otherChanges, continuity: movement.continuityDifference };
  });
  const summary = [`*${title} · ${report.branch}* · ${report.asOf}`];
  const totals = [];
  for (const currency of new Set(report.rows.map(row => row.currency))) {
    const accounts = report.rows.filter(row => row.currency === currency);
    const selected = ranked.filter(row => row.currency === currency);
    const branch = accounts.reduce((sum, row) => sum + row.closingDebt, 0);
    const debt = selected.reduce((sum, row) => sum + row.closingDebt, 0);
    const noReceipts = selected.filter(row => row.totalCashReceived === 0).length;
    const unavailable = !report.receiptsAvailable || selected.some(row => row.totalCashReceived === null);
    const share = branch ? (100 * debt / branch).toFixed(1) + "%" : "—";
    summary.push(`*${currency}* · القائمة ${money(debt)} من ${money(branch)} (${share})`,
      unavailable ? "إيصالات القبض غير متاحة" : `دون قبض منذ أول السنة · ${noReceipts}`);
    if (selected.length) totals.push(`${currency}   ·   ${money(debt)}`);
  }
  if (new Set(report.rows.map(row => row.currency)).size > 1) summary.push("الترتيب بالقيمة الرقمية دون تحويل العملات.");
  if (report.warnings.some(w => w.includes("لا يطابق"))) summary.push("تنبيه · راجع مطابقة الأرصدة بين الأشهر.");
  if (!ranked.length) return { text: summary.concat("لا توجد مديونيات تبلغ الحد المطلوب.").join("\n") };
  const document: ReportExport = {
    key: limit === 100 ? "top_100_customer_debts" : "top_customer_debts", branchId: report.branchId, branch: report.branch, title, period,
    updatedAt: report.fetchedAt, source: "ERPNext", formats: ["pdf"], summary: totals, debts,
    columns: ["الزبون", "العملة", "دين البداية", "المشتريات", "المقبوض", "المتبقي"],
    rows: ranked.map((row, i) => [customerLabel(row.group, i), row.currency, row.openingDebt, row.totalInvoiced,
      report.receiptsAvailable ? row.totalCashReceived : null, row.closingDebt]),
  };
  if (limit === 100) return { document, text: report.branch + " · " + ranked.length + " حساب · " + report.asOf };
  const replies = ranked.map((row, i) => {
    const detail = debts[i];
    const display = (value: number | null) => value === null ? "غير متاح" : money(value);
    return [
      `*${i + 1} · ${document.rows[i][0]}* · ${row.currency}`, report.branch + " · " + period,
      "آخر دفعة · " + (detail.lastPayment ?? "غير متاح") + (detail.days === null ? "" : " · منذ " + detail.days + " يوم"),
      "آخر فاتورة شراء · " + (detail.lastPurchase ?? "غير متاح"),
      "دين البداية " + money(row.openingDebt) + " · المتبقي " + money(row.closingDebt),
      "المشتريات " + money(row.totalInvoiced) + " · المقبوض " + display(report.receiptsAvailable ? row.totalCashReceived : null),
      "السداد بالكشف " + money(detail.paid) + " · المرتجعات " + money(detail.returned),
      "حركات غير مصنفة " + money(detail.other) + " · فرق ترحيل الأشهر " + money(detail.continuity),
      "الفرق عن الحساب المبسط " + display(detail.difference) + " · راجع المستندات لتحديد السبب.",
      "*الشهر | المشتريات | المقبوض | دين النهاية*",
      ...row.months.map(m => [m.month, money(m.invoiced), display(report.receiptsAvailable ? m.cashReceived : null), money(m.closingDebt)].join(" | ")),
      "أرسل رقمًا آخر من القائمة أو 00 للرئيسية.",
    ].join("\n");
  });
  return { text: summary.join("\n"), document, replies };
}

export function customerLabel(value: string, index: number) {
  return value.replace(/\+?(?:[\d٠-٩۰-۹][ ().\-]*){7,}[\d٠-٩۰-۹]/gu, "")
    .replace(/^[\s·/–-]+|[\s·/–-]+$/gu, "") || "زبون " + (index + 1);
}
