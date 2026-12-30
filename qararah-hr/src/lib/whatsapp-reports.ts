import { handleCenter, clearCenter } from "@/lib/whatsapp-centers";
import { centerInput, legacyRequests, ownerWords } from "@/lib/whatsapp-center-input";
import { isCatalogChoice, isCatalogRequest, parseCatalogRequest } from "@/lib/whatsapp-catalog-policy";
import { beginBranchDialogue, readBranchDialogue, claimBranchDialogue, finishBranchDialogue } from "@/lib/whatsapp-branch-dialogue-store";
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { tripoliDate } from "@/lib/qararah-exchange";
import { fetchSalesReport } from "@/lib/erpnext-sales";
import { combineCustomerGroupSalesAndDebts, customerGroupPdfHighlights } from "@/lib/customer-group-sales";
import { fetchProfitReport } from "@/lib/qararah-profit-report";
import { fetchCustomerGroupCollections } from "@/lib/erpnext-group-collections";
import { handleBranchDialogue } from "@/lib/whatsapp-branch-dialogue";
import { cancelBranchDialogue } from "@/lib/whatsapp-branch-dialogue-store";
import { parseGroupInteraction, comparisonDates, buildGroupDetailsDocument, formatGroupComparison, type ReportContext } from "@/lib/whatsapp-group-interaction";
import { saveGroupContext, readGroupContext } from "@/lib/whatsapp-group-context";
import { formatGroupCollections } from "@/lib/whatsapp-group-collections";
import { fetchDebts } from "@/lib/erpnext-debts";
import { fetchPayables } from "@/lib/erpnext-payables";
import { fetchStock } from "@/lib/erpnext-stock";
import { fetchInventoryBranch } from "@/lib/inventory-analysis-source";
import { analyzeInventory } from "@/lib/inventory-analysis";
import { salesFromDrive, debtsFromDrive, payablesFromDrive, stockFromDrive } from "@/lib/qararah-drive-fallback";
import { topDebtReport } from "@/lib/whatsapp-top-debts";
import { topDebtRequest, reportBranches, branchComparisonScope, canRunCommand, helpMenu, isHelpCommand, needsBranchSelection, normalizeCommand, normalizePhone, parseAttendanceRequest, parseCustomerGroupCommand, resolveReportCommand, splitWhatsAppText, topDebtorsByCurrency, usesSimplifiedReports } from "@/lib/whatsapp-report-policy";
import { sortStockRows, customerGroupDebtDate, customerGroupMonths, customerGroupPeriod, customerGroupProfitMatrix, customerGroupProfitRanking,
  customerGroupSalesMatrix, customerGroupSalesRanking, dormantItemsByUnit, previousMonthToDate,
  salesTotal, shiftMonthClamped, stockValue } from "@/lib/whatsapp-report-metrics";
import { formatWhatsAppNumber, type ReportExport, type ReportCell } from "@/lib/whatsapp-report-export";
import { ReportFileDeliveryError } from "@/lib/whatsapp-report-errors";
import { buildTodayAttendanceReport, attendanceOptionsMenu } from "@/lib/whatsapp-attendance";

export { normalizePhone, normalizeCommand } from "@/lib/whatsapp-report-policy";

export function validMetaSignature(body: string, signature: string | null) {
  const secret = process.env.WHATSAPP_META_APP_SECRET;
  if (!secret || !signature?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(body).digest("hex");
  const received = signature.slice(7);
  return received.length === expected.length && timingSafeEqual(Buffer.from(received), Buffer.from(expected));
}

async function withFallback<T>(live: () => Promise<T>, drive: () => Promise<{ payload: T; snapshot: { fetchedAt: string } }>) {
  try { return { data: await live(), source: "ERPNext", savedAt: new Date().toISOString() }; }
  catch { const result = await drive(); return { data: result.payload, source: "Google Drive", savedAt: result.snapshot.fetchedAt }; }
}

function assertErpAccess() {
  if (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" &&
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true")
    throw new Error("إذن استخدام اتصال ERP للتجربة غير مفعّل.");
}
const money = formatWhatsAppNumber;
const monthNames = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس",
  "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const monthName = (month: number) => monthNames[month - 1];

async function customerGroupSalesDetails(branch: string, from: string, to: string, debtDate: string,
  groupSales: { name: string; amount: number }[], selectedMonths: number[] | null = null) {
  const [customerReport, debts] = await Promise.all([
    fetchSalesReport({ branch, from, to, group: "Customer", measure: "Value" }),
    withFallback(() => fetchDebts(branch, debtDate), () => debtsFromDrive(branch, debtDate)),
  ]);
  if (!debts.data.directoryAvailable)
    throw new Error("دليل العملاء غير متاح؛ لا يمكن إعداد تفاصيل مبيعات ومديونية العملاء من نسخة الذمم المحفوظة.");
  const monthFields = customerReport.columns.filter(column => column.fieldname !== "entity" &&
    column.fieldname !== "entity_name" && column.fieldname !== "total");
  if (selectedMonths && selectedMonths.some(month => !monthFields[month - 1]))
    throw new Error("أعمدة شهور مبيعات العملاء غير مكتملة.");
  const customerSales = customerReport.rows.filter(row => String(row.entity || "").trim()).map(row => {
    const amount = selectedMonths ? selectedMonths.reduce((sum, month) => {
      const value = row[monthFields[month - 1].fieldname];
      if (value === null || value === undefined || !Number.isFinite(Number(value)))
        throw new Error("قيمة شهرية ناقصة في مبيعات عميل.");
      return sum + Number(value);
    }, 0) : Number(row.total);
    if (!Number.isFinite(amount)) throw new Error("قيمة مبيعات عميل غير صالحة.");
    return { code: String(row.entity).trim(), amount };
  });
  const combined = combineCustomerGroupSalesAndDebts({ groupSales, customerSales,
    directory: debts.data.customers.map(customer => ({ code: customer.code, name: customer.name,
      group: customer.group })),
    debts: debts.data.rows, credits: debts.data.customerCredits,
    agingAvailable: debts.data.agingAvailable });
  const groupDebtRows: ReportCell[][] = [];
  for (const group of combined.groups) {
    const currencies = group.debts.length ? group.debts : [null];
    currencies.forEach((debt, index) => groupDebtRows.push([
      group.name, index === 0 ? group.sales : null, debt?.balance ?? 0,
      debt ? debt.overdue : debts.data.agingAvailable ? 0 : null,
      debt?.credits ?? 0, debt?.currency || "—",
    ]));
  }
  const bySales = (a: typeof combined.customers[number], b: typeof combined.customers[number]) =>
    b.sales - a.sales || a.name.localeCompare(b.name, "ar");
  const customerRows: ReportCell[][] = [...combined.customers].sort(bySales).map(customer => [
    customer.group, customer.name, customer.code, customer.sales, customer.balance,
    customer.overdue, customer.credits, customer.currency,
  ]);
  const pdfCustomerRows: ReportCell[][] = customerGroupPdfHighlights(combined).sort(bySales).map(customer => [
    customer.group, customer.name, customer.code, customer.sales, customer.balance,
    customer.overdue, customer.credits, customer.currency,
  ]);
  const sections = [
    { title: "مديونية مجموعات العملاء", columns: ["مجموعة العميل", "صافي المبيعات بعملة الشركة",
      "المديونية", "منها متأخر", "أرصدة دائنة", "عملة الذمم"], rows: groupDebtRows },
    { title: "تفاصيل العملاء", columns: ["مجموعة العميل", "العميل", "رمز العميل",
      "صافي المبيعات بعملة الشركة", "المديونية", "منها متأخر", "أرصدة دائنة", "عملة الذمم"],
      rows: customerRows, pdfRows: pdfCustomerRows,
      pdfNote: `يعرض PDF أبرز ${pdfCustomerRows.length} صفًا من ${customerRows.length} صف عميل. جميع العملاء وتفاصيلهم في Excel.` },
  ];
  const lines = combined.groups.slice(0, 5).map((group, index) => {
    const debtsText = group.debts.length ? group.debts.map(row =>
      `${money(row.balance)} ${row.currency} دين` +
      (row.overdue === null ? " · المتأخر غير متاح" : ` · ${money(row.overdue)} متأخر`) +
      (row.credits ? ` · ${money(row.credits)} دائن` : "")).join("؛ ") : "لا رصيد ذمم";
    return `${index + 1}. ${group.name}: صافي مبيعات ${money(group.sales)} بعملة الشركة · ${debtsText}`;
  });
  if (combined.groups.length > 5) lines.push(`تفاصيل ${combined.groups.length - 5} مجموعات أخرى في الملفين.`);
  lines.push("كل العملاء في Excel؛ PDF يبرز أهم العملاء بكل مجموعة.");
  const notes = [`الذمم حتى ${debtDate} من ${debts.source} (تحديث ${debts.savedAt})؛ قد تشمل سنوات سابقة.`,
    "صافي المبيعات كما يعرضه Sales Analytics بعملة الشركة؛ المديونية والمتأخر والدائن منفصلة حسب عملة الحساب.",
    "المجموعات الرئيسية محسوبة مباشرة دون جمع مبيعات مجموعاتها الفرعية مرتين.",
    "ربط العميل بالمجموعة حسب دليل العملاء الحالي في ERPNext.",
    "تفاصيل جميع العملاء في Excel؛ PDF يعرض أبرز العملاء فقط لتناسب ذاكرة الخدمة.",
    ...(debts.data.agingAvailable ? [] : ["أعمار الذمم غير متاحة؛ المتأخر غير محسوب."])];
  const customerTotal = customerSales.reduce((sum, row) => sum + row.amount, 0);
  return { combined, sections, lines, notes, customerTotal,
    source: debts.source === "ERPNext" ? "ERPNext" : `ERPNext + ${debts.source}` };
}

async function salesPeriod(branch: string, from: string, to: string) {
  const filters = { branch, from, to, group: "Item Group", measure: "Value" };
  const result = await withFallback(() => fetchSalesReport(filters), () => salesFromDrive(filters));
  return { ...result, total: salesTotal(result.data.rows) };
}

export async function buildCustomerGroupCollectionsReport(branch: string, year: number | null, month: number | null) {
  assertErpAccess();
  const today = tripoliDate();
  const selectedYear = year ?? Number(today.slice(0, 4));
  // No arguments means this month; a year alone means the whole year to date.
  const selectedMonth = month ?? (year === null ? Number(today.slice(5, 7)) : null);
  const period = customerGroupPeriod(today, selectedYear, selectedMonth);
  const report = await fetchCustomerGroupCollections(branch, selectedYear, selectedMonth);
  return formatGroupCollections(report, period.from);
}

export async function buildCustomerGroupSalesReport(branch: string, year: number | null,
  month: number | null = null, months: number[] | null = null) {
  assertErpAccess();
  if (year !== null && month === null || months !== null)
    return buildCustomerGroupSalesMatrixReport(branch, year, months);
  const { from, to } = customerGroupPeriod(tripoliDate(), year, month);
  const data = await fetchSalesReport({ branch, from, to, group: "Customer Group", measure: "Value" });
  if (!data.rows.length) throw new Error("بيانات مبيعات مجموعات العملاء غير متاحة لهذه الفترة.");
  const ranked = customerGroupSalesRanking(data.rows);
  const total = ranked.reduce((sum, row) => sum + row.amount, 0);
  const details = await customerGroupSalesDetails(branch, from, to, to, ranked);
  const lines = [`📈 تحليل المبيعات حسب مجموعة العميل — ${data.branchName}`,
    `الفترة: ${from} إلى ${to}`, `إجمالي صافي المبيعات: ${money(total)} بعملة الشركة`,
    `المديونية حتى ${to} وقد تشمل أرصدة قديمة:`, ...details.lines];
  lines.push(`المصدر: ${details.source} · المبيعات ${data.fetchedAt}`);
  const document: ReportExport = { key: "customer_group_sales", branchId: branch,
    title: "تحليل المبيعات حسب مجموعة العميل", branch: data.branchName, period: `${from} — ${to}`,
    source: details.source, updatedAt: data.fetchedAt,
    summary: [`إجمالي صافي المبيعات: ${money(total)} بعملة الشركة`, `مجموعات العملاء: ${details.combined.groups.length}`],
    columns: ["الترتيب", "مجموعة العميل", "صافي المبيعات بعملة الشركة"],
    rows: details.combined.groups.map((row, index) => [index + 1, row.name, row.sales]),
    sections: details.sections, notes: details.notes,
    audit: { sourceReport: "ERPNext · Sales Analytics · Customer Group",
      method: "مبيعات المجموعة المباشرة = إجماليها ناقص الفروع المباشرة. مبيعات العملاء مصدرها Sales Analytics Customer؛ الذمم من تقرير العملاء حتى نهاية الفترة.",
      checks: [{ period: `${from} — ${to}`, sourceTotal: Number(data.rows[0]?.total ?? 0),
        calculatedTotal: details.customerTotal, difference: details.customerTotal - Number(data.rows[0]?.total ?? 0),
        currency: "عملة الشركة" }],
      notes: [...details.notes, "مطابقة الإجمالي لا تعني اعتماد المعالجة المحاسبية قبل مراجعة المحاسبين."] } };
  return { text: lines.join("\n"), source: details.source, document };
}

export async function buildCustomerGroupProfitReport(branch: string, year: number | null,
  month: number | null = null, months: number[] | null = null) {
  assertErpAccess();
  if (year !== null && month === null || months !== null)
    return buildCustomerGroupProfitMatrixReport(branch, year, months);
  const { from, to } = customerGroupPeriod(tripoliDate(), year, month);
  const data = await fetchProfitReport(branch, from, to, "Customer Group");
  const ranked = customerGroupProfitRanking(data.rows);
  if (!ranked.length) throw new Error("لا توجد بيانات ربحية لمجموعات العملاء في الفترة المحددة.");
  const currencies = [...new Set(ranked.map(row => row.currency))];
  const profitSourceRow = data.rows.find(row => String(row.customer_group).toLowerCase() === "total");
  const profitSource = currencies.length === 1 && profitSourceRow?.gross_profit != null ?
    Number(profitSourceRow.gross_profit) : null;
  const profitCalculated = ranked.reduce((sum, row) => sum + row.amount, 0);
  if (profitSource !== null && (!Number.isFinite(profitSource) || Math.abs(profitCalculated - profitSource) > 0.01))
    throw new Error("إجمالي الربحية لا يطابق تفاصيل تقرير ERPNext.");
  const lines = [`📊 تحليل الربحية حسب مجموعة العميل — ${data.branch}`,
    `الفترة: ${from} إلى ${to}`];
  const rows: ReportCell[][] = [];
  for (const currency of currencies) {
    const group = ranked.filter(row => row.currency === currency);
    const total = group.reduce((sum, row) => sum + row.amount, 0);
    lines.push(`\n${currency} — الربح الإجمالي: ${money(total)}`);
    group.slice(0, 20).forEach((row, index) => lines.push(
      `${index + 1}. ${row.name}: ربح ${money(row.amount)} · مبيعات ${money(row.sales)}`));
    if (group.length > 20) lines.push(`و${group.length - 20} مجموعة أخرى في الملفين.`);
    group.forEach((row, index) => rows.push([index + 1, row.name, row.sales, row.amount, row.currency]));
  }
  lines.push(`\nالمصدر: ERPNext · آخر تحديث: ${data.fetchedAt}`);
  const document: ReportExport = { key: "customer_group_profit", branchId: branch,
    title: "تحليل الربحية حسب مجموعة العميل", branch: data.branch, period: `${from} — ${to}`,
    source: "ERPNext", updatedAt: data.fetchedAt,
    summary: currencies.map(currency => `${currency}: ربح إجمالي ${money(ranked.filter(row => row.currency === currency)
      .reduce((sum, row) => sum + row.amount, 0))}`),
    columns: ["الترتيب", "مجموعة العميل", "المبيعات", "الربح الإجمالي", "العملة"], rows,
    notes: ["الترتيب من أعلى ربح إجمالي إلى أقل ربح داخل كل عملة. لا تُجمع العملات المختلفة."],
    audit: { sourceReport: "ERPNext · Gross Profit · Customer Group",
      method: "الربح الإجمالي = قيمة البيع ناقص قيمة الشراء كما يعرضها تقرير ERPNext؛ تُدرج المرتجعات حسب إعداد التقرير.",
      checks: [{ period: `${from} — ${to}`, sourceTotal: profitSource,
        calculatedTotal: profitCalculated, difference: profitSource === null ? null : profitCalculated - profitSource,
        currency: currencies.length === 1 ? currencies[0] : "عملات متعددة" }],
      notes: ["تُفصل العملات. راجع المحاسب لتأكيد تكلفة الشراء والمرتجعات قبل اعتماد الربحية."] } };
  return { text: lines.join("\n"), source: "ERPNext", document };
}

async function buildCustomerGroupSalesMatrixReport(branch: string, requestedYear: number | null,
  requestedMonths: number[] | null) {
  const today = tripoliDate();
  const selection = customerGroupMonths(today, requestedYear, requestedMonths);
  const from = `${selection.year}-01-01`;
  const to = selection.year === Number(today.slice(0, 4)) ? today : `${selection.year}-12-31`;
  const data = await fetchSalesReport({ branch, from, to, group: "Customer Group", measure: "Value" });
  const monthColumns = data.columns.filter(column => column.fieldname !== "entity" && column.fieldname !== "total");
  if (monthColumns.length !== selection.endMonth)
    throw new Error("أعمدة الشهور في تحليل المبيعات لا تغطي الفترة المطلوبة.");
  const displayedMonths = requestedMonths ? selection.months : Array.from({ length: 12 }, (_, index) => index + 1);
  const fields = monthColumns.map((column, index) => ({ month: index + 1, field: column.fieldname }));
  const matrix = customerGroupSalesMatrix(data.rows, fields, displayedMonths);
  const total = matrix.rows.reduce((sum, row) => sum + row.total, 0);
  const debtDate = customerGroupDebtDate(today, selection.year, requestedMonths ? selection.months : null);
  const details = await customerGroupSalesDetails(branch, from, to, debtDate,
    matrix.rows.map(row => ({ name: row.name, amount: row.total })), requestedMonths);
  const period = requestedMonths ? `شهور ${selection.months.join("، ")} من ${selection.year}` :
    `${selection.year}-01-01 — ${to}`;
  const lines = [`📈 تحليل المبيعات حسب مجموعة العميل — ${data.branchName}`, `الفترة: ${period}`,
    `إجمالي صافي المبيعات: ${money(total)} بعملة الشركة`, `المديونية حتى ${debtDate} وقد تشمل أرصدة قديمة:`,
    ...details.lines];
  if (!requestedMonths && selection.endMonth < 12) lines.push("الشهور القادمة بلا بيانات بعد.");
  lines.push(`المصدر: ${details.source} · المبيعات ${data.fetchedAt}`);
  const document: ReportExport = { key: "customer_group_sales", branchId: branch,
    title: "تحليل المبيعات حسب مجموعة العميل", branch: data.branchName, period,
    source: details.source, updatedAt: data.fetchedAt,
    summary: [`إجمالي صافي المبيعات للشهور المعروضة: ${money(total)} بعملة الشركة`,
      `مديونية العملاء حتى ${debtDate}`, `مجموعات العملاء: ${details.combined.groups.length}`],
    columns: ["مجموعة العميل", ...displayedMonths.map(monthName), "الإجمالي"],
    rows: details.combined.groups.map(group => {
      const sales = matrix.rows.find(row => row.name === group.name);
      return [group.name, ...(sales?.amounts || displayedMonths.map(month =>
        month > selection.endMonth ? null : 0)), group.sales];
    }),
    sections: details.sections,
    notes: ["الشهر الجاري حتى تاريخ الطلب؛ الشهور القادمة فارغة وليست صفرًا.", ...details.notes],
    audit: { sourceReport: "ERPNext · Sales Analytics · Customer Group · Monthly",
      method: "قيمة كل مجموعة في الشهر = قيمة المجموعة في ERPNext ناقص إجماليات فروعها المباشرة. الإجمالي هو مجموع الشهور المعروضة.",
      checks: matrix.checks.filter(check => displayedMonths.includes(check.month)).map(check => ({
        period: `${selection.year}-${String(check.month).padStart(2, "0")}`,
        sourceTotal: check.source, calculatedTotal: check.calculated,
        difference: check.difference, currency: "عملة الشركة" })),
      notes: [...details.notes,
        "المطابقة مع إجمالي ERPNext لا تعني اعتماد تعريف المبيعات محاسبيًا قبل مراجعة المحاسبين."] } };
  return { text: lines.join("\n"), source: details.source, document };
}

async function buildCustomerGroupProfitMatrixReport(branch: string, requestedYear: number | null,
  requestedMonths: number[] | null) {
  const today = tripoliDate();
  const selection = customerGroupMonths(today, requestedYear, requestedMonths);
  const displayedMonths = requestedMonths ? selection.months : Array.from({ length: 12 }, (_, index) => index + 1);
  const reports: { month: number; rows: Record<string, string | number | null>[];
    fetchedAt: string; branch: string }[] = [];
  for (let start = 0; start < selection.months.length; start += 3) {
    const batch = selection.months.slice(start, start + 3);
    const fetched = await Promise.all(batch.map(async month => {
      const dates = customerGroupPeriod(today, selection.year, month);
      const data = await fetchProfitReport(branch, dates.from, dates.to, "Customer Group");
      return { month, rows: data.rows, fetchedAt: data.fetchedAt, branch: data.branch };
    }));
    reports.push(...fetched);
  }
  const matrix = customerGroupProfitMatrix(reports, displayedMonths);
  if (!matrix.rows.length) throw new Error("لا توجد بيانات ربحية لمجموعات العملاء في الشهور المحددة.");
  const period = requestedMonths ? `شهور ${selection.months.join("، ")} من ${selection.year}` :
    `${selection.year}-01-01 — ${selection.year === Number(today.slice(0, 4)) ? today : `${selection.year}-12-31`}`;
  const currencies = [...new Set(matrix.rows.map(row => row.currency))];
  const lines = [`📊 تحليل الربحية حسب مجموعة العميل — ${reports[0].branch}`, `الفترة: ${period}`,
    "الترتيب حسب إجمالي الربح في الشهور المعروضة:"];
  for (const currency of currencies) {
    const group = matrix.rows.filter(row => row.currency === currency);
    lines.push(`\n${currency}: ربح ${money(group.reduce((sum, row) => sum + row.total, 0))}`);
    group.slice(0, 20).forEach((row, index) => lines.push(
      `${index + 1}. ${row.name}: ربح ${money(row.total)} · مبيعات ${money(row.sales)}`));
    if (group.length > 20) lines.push(`و${group.length - 20} مجموعة أخرى في الملفين.`);
  }
  if (!requestedMonths && selection.endMonth < 12) lines.push("الشهور القادمة بلا بيانات بعد.");
  const fetchedAt = reports.map(report => report.fetchedAt).sort().at(-1)!;
  lines.push(`المصدر: ERPNext · آخر تحديث: ${fetchedAt}`);
  const document: ReportExport = { key: "customer_group_profit", branchId: branch,
    title: "تحليل الربحية حسب مجموعة العميل", branch: reports[0].branch, period,
    source: "ERPNext", updatedAt: fetchedAt,
    summary: currencies.map(currency => `${currency}: ربح ${money(matrix.rows.filter(row => row.currency === currency)
      .reduce((sum, row) => sum + row.total, 0))}`),
    columns: ["مجموعة العميل", ...displayedMonths.map(monthName), "إجمالي الربح", "إجمالي المبيعات", "العملة"],
    rows: matrix.rows.map(row => [row.name, ...row.amounts, row.total, row.sales, row.currency]),
    notes: ["الترتيب حسب إجمالي الربح داخل كل عملة؛ لا تُجمع العملات المختلفة.",
      "الشهر الجاري حتى تاريخ الطلب؛ الشهور القادمة فارغة وليست صفرًا."],
    audit: { sourceReport: "ERPNext · Gross Profit · Customer Group · Monthly",
      method: "الربح الشهري كما يعرضه Gross Profit. إجمالي المجموعة = مجموع الأرباح الشهرية للفترة المعروضة.",
      checks: matrix.checks.map(check => ({ period: `${selection.year}-${String(check.month).padStart(2, "0")}`,
        sourceTotal: check.source, calculatedTotal: check.calculated,
        difference: check.difference, currency: check.currency || "عملات متعددة أو غير محددة" })),
      notes: ["إذا تعددت العملات فلا تُقارن بإجمالي واحد.",
        "المطابقة مع ERPNext لا تغني عن مراجعة المحاسب لتكلفة الشراء والمرتجعات."] } };
  return { text: lines.join("\n"), source: "ERPNext", document };
}

export async function buildSalesTodayReport(branch: string) {
  assertErpAccess();
  const today = tripoliDate();
  const sales = await salesPeriod(branch, today, today);
  const document: ReportExport = { key: "sales_today", branchId: branch, title: "مبيعات اليوم",
    branch: sales.data.branchName, period: today, source: sales.source, updatedAt: sales.savedAt,
    summary: [`إجمالي المبيعات: ${money(sales.total)} بعملة الشركة`],
    columns: ["البيان", "القيمة بعملة الشركة"], rows: [["إجمالي المبيعات", sales.total]] };
  return { text: [`🛒 مبيعات اليوم — ${sales.data.branchName}`, `التاريخ: ${today}`,
    `الإجمالي: ${money(sales.total)} بعملة الشركة`, `المصدر: ${sales.source} · آخر تحديث: ${sales.savedAt}`].join("\n"),
    source: sales.source, document };
}

export async function buildSalesMonthReport(branch: string) {
  assertErpAccess();
  const today = tripoliDate();
  const from = `${today.slice(0, 7)}-01`;
  const current = await salesPeriod(branch, from, today);
  const previousDates = previousMonthToDate(today);
  const lines = [`📈 مبيعات الشهر — ${current.data.branchName}`, `الفترة: ${from} إلى ${today}`,
    `الإجمالي: ${money(current.total)} بعملة الشركة`, `المصدر: ${current.source} · آخر تحديث: ${current.savedAt}`];
  const document: ReportExport = { key: "sales_month", branchId: branch, title: "مبيعات الشهر ومقارنتها",
    branch: current.data.branchName, period: `${from} — ${today}`, source: current.source,
    updatedAt: current.savedAt, summary: [`مبيعات الفترة الحالية: ${money(current.total)} بعملة الشركة`],
    columns: ["الفترة", "من", "إلى", "المبيعات بعملة الشركة", "المصدر"],
    rows: [["الشهر الحالي", from, today, current.total, current.source]] };
  try {
    const previous = await salesPeriod(branch, previousDates.from, previousDates.to);
    lines.push(`الشهر السابق حتى اليوم المناظر (${previousDates.from} إلى ${previousDates.to}): ${money(previous.total)}`);
    lines.push(previous.total ? `التغير: ${money((current.total - previous.total) / Math.abs(previous.total) * 100)}٪` :
      "التغير: لا توجد قيمة أساس لحساب النسبة.");
    lines.push(`مصدر المقارنة: ${previous.source} · آخر تحديث: ${previous.savedAt}`);
    document.rows.push(["الشهر السابق حتى اليوم المناظر", previousDates.from, previousDates.to, previous.total, previous.source]);
    document.summary.push(previous.total ? `التغير: ${money((current.total - previous.total) / Math.abs(previous.total) * 100)}٪` :
      "لا توجد قيمة أساس لحساب نسبة التغير.");
    document.source = [...new Set([current.source, previous.source])].join(" + ");
    return { text: lines.join("\n"), source: document.source, document };
  } catch {
    lines.push("مقارنة الشهر السابق غير متاحة لعدم اكتمال بيانات نفس الفترة.");
    document.notes = ["مقارنة الشهر السابق غير متاحة لعدم اكتمال بيانات نفس الفترة."];
    return { text: lines.join("\n"), source: current.source, document };
  }
}

export async function buildStagnantStockReport(branch: string) {
  assertErpAccess();
  const today = tripoliDate();
  const from = shiftMonthClamped(today, -6);
  const input = await fetchInventoryBranch(branch, from, today, "auto", false);
  const coverage = input.source.coverage;
  if (!input.sales || !input.ledger || input.source.asOf !== today ||
      (coverage && (coverage.completeMonths !== coverage.totalMonths || coverage.continuityProblems.length)))
    throw new Error("سجل المبيعات وحركة المخزون لآخر ستة أشهر غير مكتمل؛ لا يمكن تأكيد الأصناف الراكدة.");
  const analysis = analyzeInventory([input], { from, to: today, oldDollar: 1, currentDollar: 1,
    loadingPercent: 0, slowPercent: 0, targetCoverageMonths: 6 });
  const groups = dormantItemsByUnit(analysis.items, from);
  const count = [...groups.values()].reduce((sum, items) => sum + items.length, 0);
  const lines = [`📦 الأصناف دون بيع خلال 6 أشهر — ${input.name}`, `الفترة: ${from} إلى ${today}`,
    `عدد الأصناف المؤكدة ذات رصيد متوفر: ${count}`];
  let shown = 0;
  for (const [unit, items] of groups) {
    if (shown >= 20) break;
    lines.push(`\n${unit}:`);
    for (const item of items.slice(0, 20 - shown)) {
      lines.push(`${++shown}. ${item.name} (${item.code}) — ${money(item.qty)} ${unit}`);
    }
  }
  if (count > shown) lines.push(`و${count - shown} صنف آخر؛ الترتيب من الأكبر للأصغر داخل كل وحدة قياس.`);
  if (!count) lines.push("لا توجد أصناف يمكن تأكيد ركودها بهذه البيانات.");
  const source = input.source.kind === "drive" ? "Google Drive" : "ERPNext";
  lines.push(`المصدر: ${source} · آخر تحديث: ${input.source.fetchedAt}`);
  const rows: ReportCell[][] = [...groups.values()].flatMap(items => items.map(item =>
    [item.name, item.code, item.qty, item.unit, item.availableSince]));
  const document: ReportExport = { key: "stagnant_stock", branchId: branch,
    title: "الأصناف دون بيع خلال ستة أشهر", branch: input.name, period: `${from} — ${today}`,
    source, updatedAt: input.source.fetchedAt, summary: [`الأصناف المؤكدة ذات رصيد متوفر: ${count}`],
    columns: ["الصنف", "الرمز", "الكمية المتوفرة", "الوحدة", "متوفر منذ"], rows,
    notes: ["الترتيب من الأكبر إلى الأقل داخل كل وحدة قياس. استُبعدت الأصناف حديثة التوفر والبيانات غير المؤكدة."],
    audit: { sourceReport: `${source} · تحليل المبيعات وحركة المخزون`,
      method: "صنف برصيد موجب، متوفر منذ بداية الفترة، وصافي بيعه صفر خلال ستة أشهر، مع سجل حركة مكتمل.",
      checks: [{ period: `${from} — ${today}`, sourceTotal: null, calculatedTotal: count,
        difference: null, currency: "صنف" }],
      notes: ["لا يوجد إجمالي مستقل للأصناف الراكدة في المصدر للمطابقة الآلية.",
        ...(coverage ? [`تغطية الأشهر: ${coverage.completeMonths} من ${coverage.totalMonths}.`] : []),
        "يلزم اعتماد تعريف الركود ومعالجة التحويلات من المحاسبين وإدارة المخزون."] } };
  return { text: lines.join("\n"), source, document };
}

export async function buildBranchComparisonReport(selectedBranches?: string[]) {
  assertErpAccess();
  const today = tripoliDate();
  const from = `${today.slice(0, 7)}-01`;
  const branches = reportBranches.filter(branch => selectedBranches ? selectedBranches.includes(branch.id) : branch.id !== "holding");
  const results = await Promise.allSettled(branches.map(branch => salesPeriod(branch.id, from, today)));
  const lines = [`📊 مقارنة مبيعات الفروع`, `الفترة نفسها لكل الفروع: ${from} إلى ${today}`];
  const sources = new Set<string>();
  const unavailable: string[] = [];
  const rows: ReportCell[][] = [];
  results.forEach((result, index) => {
    if (result.status === "rejected") { unavailable.push(branches[index].name); return; }
    sources.add(result.value.source);
    rows.push([branches[index].name, result.value.total, result.value.source, result.value.savedAt]);
    lines.push(`• ${branches[index].name}: ${money(result.value.total)} بعملة الشركة · ${result.value.source} (${result.value.savedAt})`);
  });
  if (!sources.size) throw new Error("لم تتوفر بيانات مبيعات أي فرع للمقارنة.");
  if (unavailable.length) lines.push(`مقارنة جزئية؛ بيانات غير متاحة: ${unavailable.join("، ")}`);
  lines.push("كل مبلغ بعملة شركته؛ لا يُجمع أو يُرتّب عبر العملات المختلفة.");
  const source = [...sources].join(" + ");
  const document: ReportExport = { key: "branch_comparison", branchId: "holding",
    title: "مقارنة مبيعات الفروع", branch: "الإدارة العامة", period: `${from} — ${today}`,
    source, updatedAt: new Date().toISOString(), summary: [`الفروع المتاحة: ${rows.length} من ${branches.length}`],
    columns: ["الفرع", "المبيعات بعملة الشركة", "المصدر", "آخر تحديث"], rows,
    notes: ["كل مبلغ بعملة شركته؛ لا يُجمع أو يُرتّب عبر العملات المختلفة.",
      ...(unavailable.length ? [`بيانات غير متاحة: ${unavailable.join("، ")}`] : [])] };
  return { text: lines.join("\n"), source, document };
}

export async function buildStockReport(branch: string) {
  assertErpAccess();
  const to = tripoliDate();
  const from = `${to.slice(0, 7)}-01`;
  const stock = await withFallback(() => fetchStock(branch, "Stock Balance", from, to, "", ""),
    () => stockFromDrive(branch, from, to, "Stock Balance", "", ""));
  const rows = stock.data.rows.filter(row => String(row.item_code || "").trim() && Number(row.bal_qty ?? row.actual_qty) > 0);
  const items = new Set(rows.map(row => String(row.item_code)));
  const warehouses = new Set(rows.map(row => String(row.warehouse || "")).filter(Boolean));
  const valued = rows.filter(row => stockValue(row) !== null);
  const lines = [`📦 مخزون ${stock.data.branch}`, `حتى ${to}`, `أصناف برصيد موجب: ${items.size}`, `المخازن: ${warehouses.size}`];
  if (valued.length === rows.length && rows.length) lines.push(`قيمة الأرصدة الموجبة: ${money(valued.reduce((sum, row) => sum + stockValue(row)!, 0))} بعملة الشركة`);
  if (!rows.length) lines.push("لا توجد أرصدة مخزون موجبة ظاهرة.");
  else {
    const top = sortStockRows(rows, valued.length === rows.length).slice(0, 10);
    lines.push(valued.length === rows.length ? "أعلى 10 أرصدة بالقيمة:" : "الأرصدة حسب الوحدة والكمية، من الأكبر للأصغر:");
    for (const row of top) lines.push(`• ${String(row.item_name || row.item_code)}: ${money(Number(row.bal_qty ?? row.actual_qty))} ${String(row.stock_uom || "")}${valued.length === rows.length ? ` · ${money(stockValue(row)!)}` : ""}`);
  }
  lines.push(`المصدر: ${stock.source} · آخر تحديث: ${stock.savedAt}`);
  const sorted = sortStockRows(rows, valued.length === rows.length);
  const document: ReportExport = { key: "stock", branchId: branch, title: "رصيد المخزون",
    branch: stock.data.branch, period: `حتى ${to}`, source: stock.source, updatedAt: stock.savedAt,
    summary: [`أصناف برصيد موجب: ${items.size}`, `المخازن: ${warehouses.size}`,
      ...(valued.length === rows.length && rows.length ?
        [`قيمة الأرصدة الموجبة: ${money(valued.reduce((sum, row) => sum + stockValue(row)!, 0))} بعملة الشركة`] : [])],
    columns: ["الصنف", "الرمز", "المخزن", "الكمية", "الوحدة", "القيمة بعملة الشركة"],
    rows: sorted.map(row => [String(row.item_name || row.item_code), String(row.item_code),
      String(row.warehouse || ""), Number(row.bal_qty ?? row.actual_qty), String(row.stock_uom || ""), stockValue(row)]),
    notes: ["القيم تشمل الأرصدة الموجبة فقط؛ تفاصيل المخزون الكامل متاحة داخل HR."] };
  return { text: lines.join("\n"), source: stock.source, document };
}

export async function buildReceivablesReport(branch: string) {
  assertErpAccess();
  const to = tripoliDate();
  const debts = await withFallback(() => fetchDebts(branch, to), () => debtsFromDrive(branch, to));
  const byCurrency = topDebtorsByCurrency(debts.data.rows);
  const lines = [`💳 مديونية عملاء ${debts.data.branch}`, `حتى ${to}`];
  if (!byCurrency.size) lines.push("لا توجد أرصدة مدينة موجبة ظاهرة.");
  for (const [currency, group] of byCurrency) {
    lines.push(`\n${currency}: ${money(group.total)} · ${group.count} مدين`);
    lines.push(`أعلى ${group.top.length} مدينًا (${currency}):`);
    group.top.forEach((row, index) => lines.push(`${index + 1}. ${row.name} — ${money(row.balance)} ${currency}`));
  }
  lines.push(`\nالمصدر: ${debts.source} · آخر تحديث: ${debts.savedAt}`);
  const document: ReportExport = { key: "receivables", branchId: branch,
    title: "مديونية العملاء", branch: debts.data.branch, period: `حتى ${to}`,
    source: debts.source, updatedAt: debts.savedAt,
    summary: [...byCurrency].map(([currency, group]) => `${currency}: ${money(group.total)} · ${group.count} مدين`),
    columns: ["العميل", "رمز العميل", "الرصيد", "العملة", "آخر سداد"],
    rows: [...byCurrency].flatMap(([, group]) => group.top.map(row =>
      [row.name, row.customerCode, row.balance, row.currency, row.lastPayment])),
    notes: ["يضم الجدول أعلى 20 مدينًا لكل عملة؛ لا تُجمع العملات في إجمالي واحد."],
    audit: { sourceReport: `${debts.source} · تقرير مديونية العملاء`,
      method: "إجمالي المديونية = مجموع الأرصدة المدينة الموجبة لكل عملة؛ أعلى 20 عميلًا للعرض فقط.",
      checks: [...byCurrency].map(([currency, group]) => ({ period: `حتى ${to}`,
        sourceTotal: null, calculatedTotal: group.total, difference: null, currency })),
      notes: ["مصدر التقرير لا يوفّر هنا إجماليًا مستقلًا للمطابقة الآلية؛ لا تستنتج الإجمالي من أعلى 20 فقط.",
        "تعريف الأرصدة الدائنة والتسويات وتاريخ الاستحقاق يحتاج اعتماد المحاسبين."] } };
  return { text: lines.join("\n"), source: debts.source, document };
}

export async function buildBranchManagerReport(branch: string) {
  assertErpAccess();
  const to = tripoliDate();
  const from = `${to.slice(0, 7)}-01`;
  const sales = await salesPeriod(branch, from, to);
  const total = sales.total;
  const lines = [`📊 تقرير فرع ${sales.data.branchName}`, `الفترة: ${from} إلى ${to}`,
    `المبيعات: ${money(total)} بعملة الشركة`];
  const sources = [sales.source];
  const freshness = [`المبيعات: ${sales.source} (${sales.savedAt})`];
  const unavailable: string[] = [];
  const reportRows: ReportCell[][] = [["المبيعات", total, "عملة الشركة", sales.source, sales.savedAt]];
  const sections = await Promise.allSettled([
    withFallback(() => fetchDebts(branch, to), () => debtsFromDrive(branch, to)),
    withFallback(() => fetchPayables(branch, to), () => payablesFromDrive(branch, to)),
  ]);
  const debts = sections[0];
  if (debts.status === "fulfilled") {
    const sums = new Map<string, number>();
    for (const row of debts.value.data.rows) sums.set(row.currency, (sums.get(row.currency) || 0) + row.balance);
    for (const [currency, amount] of sums) {
      lines.push(`الذمم المدينة: ${money(amount)} ${currency}`);
      reportRows.push(["الذمم المدينة", amount, currency, debts.value.source, debts.value.savedAt]);
    }
    if (!sums.size) lines.push("الذمم المدينة: لا توجد أرصدة ظاهرة");
    freshness.push(`الذمم المدينة: ${debts.value.source} (${debts.value.savedAt})`);
    sources.push(debts.value.source);
  } else unavailable.push("الذمم المدينة");
  const payables = sections[1];
  if (payables.status === "fulfilled") {
    const sums = new Map<string, number>();
    for (const row of payables.value.data.rows) if (row.balance > 0)
      sums.set(row.currency, (sums.get(row.currency) || 0) + row.balance);
    for (const [currency, amount] of sums) {
      lines.push(`الذمم الدائنة: ${money(amount)} ${currency}`);
      reportRows.push(["الذمم الدائنة", amount, currency, payables.value.source, payables.value.savedAt]);
    }
    if (!sums.size) lines.push("الذمم الدائنة: لا توجد أرصدة ظاهرة");
    freshness.push(`الذمم الدائنة: ${payables.value.source} (${payables.value.savedAt})`);
    sources.push(payables.value.source);
  } else unavailable.push("الذمم الدائنة");
  if (unavailable.length) lines.push(`غير متاح حاليًا: ${unavailable.join("، ")}`);
  lines.push("", `مصدر البيانات وآخر تحديث:\n${freshness.join("\n")}`,
    "ملخص نصي؛ التفاصيل الكاملة في تقرير المدير داخل HR.");
  const source = [...new Set(sources)].join(" + ");
  const document: ReportExport = { key: "branch_manager", branchId: branch,
    title: "تقرير مدير الفرع", branch: sales.data.branchName, period: `${from} — ${to}`,
    source, updatedAt: new Date().toISOString(), summary: [`المبيعات: ${money(total)} بعملة الشركة`],
    columns: ["المؤشر", "القيمة", "العملة", "المصدر", "آخر تحديث"], rows: reportRows,
    notes: unavailable.length ? [`بيانات غير متاحة: ${unavailable.join("، ")}`] : [] };
  return { text: lines.join("\n"), source, document };
}

async function runWhatsAppBranchReport(reportKey: string, branchId: string, requestText: string) {
  const groupPeriod = parseCustomerGroupCommand(requestText);
  return reportKey === "branch_manager" ? await buildBranchManagerReport(branchId) :
    reportKey === "stock" ? await buildStockReport(branchId) :
    reportKey === "receivables" ? await buildReceivablesReport(branchId) :
    reportKey === "sales_today" ? await buildSalesTodayReport(branchId) :
    reportKey === "sales_month" ? await buildSalesMonthReport(branchId) :
    reportKey === "stagnant_stock" ? await buildStagnantStockReport(branchId) :
    reportKey === "branch_comparison" ? await buildBranchComparisonReport(normalizeCommand(requestText) === "مقارنة الفروع" ? undefined : [branchId]) :
    reportKey === "customer_group_collections" ? await buildCustomerGroupCollectionsReport(branchId,
      groupPeriod?.year ?? null, groupPeriod?.month ?? null) :
    reportKey === "customer_group_sales" ? await buildCustomerGroupSalesReport(branchId,
      groupPeriod?.year ?? null, groupPeriod?.month ?? null, groupPeriod?.months ?? null) :
    reportKey === "customer_group_profit" ? await buildCustomerGroupProfitReport(branchId,
      groupPeriod?.year ?? null, groupPeriod?.month ?? null, groupPeriod?.months ?? null) : null;
}

export async function evaluateReportRequest(sender: string, phrase: string, options: { saveInteraction?: boolean } = {}) {
  const db = createAdminClient();
  const phone = normalizePhone(sender);
  const raw = normalizeCommand(phrase);
  let commandText = legacyRequests.get(centerInput(raw)) || raw;
  const { data: user, error: userError } = await db.from("whatsapp_report_users").select("id,name,branch_id,enabled,allowed_commands,owner_mode,simplified_reports,greet_summary")
    .eq("phone", phone || "invalid").maybeSingle();
  if (userError) throw userError;
  if (!user?.enabled) return { status: "denied" as const, userName: null, reportKey: null, branch: null, source: null, text: "" };
  if (usesSimplifiedReports(user) && ownerWords.has(centerInput(raw))) commandText = raw;
  if (isCatalogRequest(commandText)) {
    if (options.saveInteraction) await clearCenter(phone);
    let catalogPhrase = commandText;
    if (isCatalogChoice(commandText)) {
      const session = options.saveInteraction ? await readBranchDialogue(phone) : null;
      if (!session || session.report_key !== "catalog" || session.state !== "pending")
        return { status: "ignored" as const, userName: user.name, reportKey: null, branch: null, source: null, text: "" };
      if (!await claimBranchDialogue(session)) return { status: "ignored" as const, userName: user.name, reportKey: null, branch: null, source: null, text: "" };
      catalogPhrase = session.request_text + " " + commandText;
      await finishBranchDialogue(session, null);
    }
    const catalog = parseCatalogRequest(catalogPhrase, user.branch_id);
    if (catalog.kind === "denied") return { status: "denied" as const, userName: user.name, reportKey: "catalog", branch: null, source: null, text: "" };
    if (catalog.kind === "ask_sabaa") {
      if (user.branch_id !== "sabaa" && user.branch_id !== "holding") return { status: "denied" as const, userName: user.name, reportKey: "catalog", branch: null, source: null, text: "" };
      if (options.saveInteraction) await beginBranchDialogue(phone, "catalog", commandText);
      return { status: "success" as const, userName: user.name, reportKey: "catalog", branch: null, source: null,
        text: "حدد كتالوج السبعة المطلوب: أرسل «السيمافرو» أو «VIP»." };
    }
    if (catalog.kind === "unknown") return { status: "success" as const, userName: user.name, reportKey: "catalog", branch: null, source: null,
      text: "اذكر الفرع مع كلمة كتالوج، مثل «كتالوج انباك» أو «كتالوج السبعة»." };
    return { status: "success" as const, userName: user.name, reportKey: "catalog", branch: catalog.branch.access,
      source: "Google Drive", text: "كتالوج " + catalog.branch.label + ":", catalog };
  }
  const { data: commands, error: commandError } = await db.from("whatsapp_report_commands")
    .select("phrase,report_key,branch_id,enabled").eq("enabled", true);
  if (commandError) throw commandError;
  let actual: { minimum: number; branch: string } | undefined;
  let debtPdf: { branch: string; asOf: string; document?: ReportExport } | undefined;
  if (raw !== commandText) {
    if (options.saveInteraction) await clearCenter(phone);
  } else if (!topDebtRequest(commandText)) {
    const result = await handleCenter(phone, commandText, user, commands || [], Boolean(options.saveInteraction), assertErpAccess);
    if (result && !("status" in result)) {
      commandText = result.legacy;
      if ("actual" in result) actual = result.actual;
      if ("debtPdf" in result) debtPdf = result.debtPdf;
    }
    else if (result) return result;
  }
  const top = topDebtRequest(commandText);
  if (top) {
    const permission = resolveReportCommand(user, commandText, commands || []);
    const base = { userName: user.name, reportKey: "customer_group_collections", branch: permission?.branch_id ?? null };
    if (!permission) {
      const choices = reportBranches.filter(b => b.id !== "holding" &&
        (commands || []).some(c => c.branch_id === b.id && c.report_key === base.reportKey && canRunCommand(user, c)));
      if (choices.length && (!top.branch || top.branch === "holding"))
        return { ...base, status: "success" as const, source: null,
          text: "اكتب «أعلى 20 مديونية» ثم اسم الفرع · " + choices.map(b => b.name).join("، ") };
      return { ...base, status: "denied" as const, source: null, text: "" };
    }
    if ((actual && actual.branch !== permission.branch_id) || (debtPdf && debtPdf.branch !== permission.branch_id))
      return { ...base, status: "denied" as const, source: null, text: "" };
    assertErpAccess();
    const cached = debtPdf?.document;
    if (debtPdf && cached && ["actual_debt","top_100_customer_debts"].includes(cached.key) && cached.branchId === permission.branch_id &&
        cached.rows.length > 0 && cached.rows.length <= 100 && cached.period.endsWith(debtPdf.asOf)) {
      return { ...base, status: "success" as const, source: "ERPNext", retryCommand: permission.phrase,
        text: cached.branch + " · " + cached.rows.length + " حساب · " + debtPdf.asOf, document: cached };
    }
    if (options.saveInteraction && !debtPdf && !actual) {
      await clearCenter(phone);
      await cancelBranchDialogue(phone);
    }
    const today = debtPdf?.asOf ?? tripoliDate();
    const loadLegacy = async () => {
      const report = await fetchCustomerGroupCollections(permission.branch_id, Number(today.slice(0, 4)), null,
        { byCustomer: true, historyLimit: 100, asOf: today });
      if (report.branchId !== permission.branch_id || report.asOf !== today) throw Error("تقرير الفرع غير مكتمل");
      return { ...topDebtReport(report, debtPdf ? 100 : 20), expanded: debtPdf ? undefined : topDebtReport(report,100).document };
    };
    const { replies, document, text, expanded } = actual
      ? await (await import("./whatsapp-actual-debt")).fetchActualDebt(actual.branch, today, actual.minimum)
      : await loadLegacy();
    let prompt = "";
    if (options.saveInteraction && (document || actual) && user.id) {
      const [current, grants] = await Promise.all([
        db.from("whatsapp_report_users").select("id,enabled,branch_id,allowed_commands").eq("phone", phone).maybeSingle(),
        db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled").eq("enabled", true),
      ]);
      if (current.error || grants.error || current.data?.id !== user.id || !grants.data?.some(c =>
        c.branch_id === permission.branch_id && c.report_key === permission.report_key &&
        c.phrase === permission.phrase && canRunCommand(current.data, c)))
        return { ...base, status: "denied" as const, source: null, text: "" };
      if (debtPdf) return { ...base, status: "success" as const, source: "ERPNext", retryCommand: permission.phrase, text, document };
      if (!document && actual) {
        await db.from("whatsapp_center_sessions").upsert({ phone, state:{ step:"debtMinimum",
          debt:{ userId:user.id, branch:actual.branch, phrase:permission.phrase, replies:[] } },
          expires_at:new Date(Date.now()+900000).toISOString() });
        return { ...base, status:"success" as const, source:"ERPNext", text };
      }
      if (!replies) throw Error("تعذر تجهيز قائمة المديونيات");
      const { error } = await db.from("whatsapp_center_sessions").upsert({
        phone, state: { step: "debtRank", debt: { userId: user.id, branch: permission.branch_id,
          phrase: permission.phrase, asOf: today, replies, expanded } }, expires_at: new Date(Date.now() + 900000).toISOString(),
      });
      if (error && actual) throw Error("تعذر حفظ التقرير.");
      if (!error) prompt = (actual ? "\nلتغيير الحد اكتب مثلاً «حد 5000» · «حد 0» للكل" : "") + "\n\n📄 لأعلى 100 مديونية اكتب PDF\nللكشف أرسل الترتيب 1–" + replies.length + " · خلال 15 دقيقة · 00 للرئيسية";
    }
    return { ...base, status: "success" as const, source: "ERPNext", retryCommand: permission.phrase, text: text + prompt,
      ...(document ? { document } : {}) };
  }
  if (isHelpCommand(commandText)) {
    const text = helpMenu(user, commands || []);
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null, text };
  }
  const dialogue = await handleBranchDialogue(phone, commandText, user, commands || [], Boolean(options.saveInteraction), runWhatsAppBranchReport);
  if (dialogue) return dialogue;
  const interaction = parseGroupInteraction(commandText);
  if (interaction) {
    let context;
    try { context = await readGroupContext(phone); }
    catch { return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null,
      text: "تعذر قراءة سياق التقرير. حاول لاحقًا أو أعد طلب 10." }; }
    if (!context) return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null,
      text: "انتهت جلسة التقرير أو لا يوجد تقرير 10 لهذا الرقم. أعد طلب 10 أولًا." };
    const permission = (commands || []).find(item => item.phrase === context.command_phrase &&
      item.branch_id === context.branch_id && item.report_key === "customer_group_collections");
    if (!canRunCommand(user, permission || null))
      return { status: "denied" as const, userName: user.name, reportKey: "customer_group_collections", branch: context.branch_id, source: null, text: "" };
    try {
      assertErpAccess();
      if (interaction.kind === "details") {
        const selected = context.groups[interaction.index - 1];
        if (!selected) return { status: "success" as const, userName: user.name, reportKey: "help", branch: context.branch_id, source: null,
          text: "رقم المجموعة غير موجود في آخر تقرير. اختر رقمًا ظاهرًا في التقرير." };
        const year = Number(context.from_date.slice(0, 4));
        const month = context.from_date.slice(5, 7) === "01" && context.as_of.slice(5, 7) !== "01" ? null : Number(context.from_date.slice(5, 7));
        const data = await fetchCustomerGroupCollections(context.branch_id, year, month, { asOf: context.as_of, includeCustomers: true });
        const detail = buildGroupDetailsDocument(context.branch_id, data.branch, context.from_date, data.asOf,
          selected, data.customerDetails || [], data.warnings, data.fetchedAt);
        return { status: "success" as const, userName: user.name, reportKey: "customer_group_collections", branch: context.branch_id,
          source: "ERPNext", text: detail.text, document: detail.document, retryCommand: permission!.phrase };
      }
      const selected = interaction.index === undefined ? undefined : context.groups[interaction.index - 1];
      if (interaction.index !== undefined && !selected) return { status: "success" as const, userName: user.name, reportKey: "help", branch: context.branch_id, source: null,
        text: "رقم المجموعة غير موجود في آخر تقرير. اختر رقمًا ظاهرًا في التقرير." };
      const dates = comparisonDates(context.as_of);
      const [current, previous] = await Promise.all([
        fetchCustomerGroupCollections(context.branch_id, Number(dates.currentFrom.slice(0, 4)), Number(dates.currentFrom.slice(5, 7)), { asOf: dates.currentTo }),
        fetchCustomerGroupCollections(context.branch_id, Number(dates.previousFrom.slice(0, 4)), Number(dates.previousFrom.slice(5, 7)), { asOf: dates.previousTo }),
      ]);
      return { status: "success" as const, userName: user.name, reportKey: "customer_group_collections", branch: context.branch_id,
        source: "ERPNext", text: formatGroupComparison(current, previous, dates, selected) };
    } catch {
      return { status: "success" as const, userName: user.name, reportKey: "help", branch: context.branch_id, source: null,
        text: "تعذر جلب تفاصيل المجموعة أو المقارنة من ERPNext. حاول لاحقًا أو تواصل مع الإدارة." };
    }
  }
  const command = resolveReportCommand(user, commandText, commands || []);
  if (!command && needsBranchSelection(user, commandText))
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null,
      source: null, text: "اذكر اسم الفرع مع الطلب. مثال: «1 السبعة» للمخزون أو «8 السبعة شهر 11» لمبيعات مجموعات العملاء. أرسل «مساعدة» لعرض كل الخيارات." };
  if (!command && /^(?:10|١٠|۱۰)(?:[ -]|$)/.test(commandText) && (commands || []).some(item =>
    item.report_key === "customer_group_collections" && canRunCommand(user, item)))
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null,
      text: "صيغة التقرير غير صحيحة. أمثلة: «10»، «10 شهر 11» أو «10 2026». للإدارة العامة أضف اسم الفرع: «10 السبعة»." };
  if (!command && /^[89](?:[ -]|$)/.test(commandText) && (commands || []).some(item =>
    item.report_key === (commandText.startsWith("8") ? "customer_group_sales" : "customer_group_profit") &&
    canRunCommand(user, item)))
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null,
      source: null, text: "صيغة الفترة غير مفهومة. أمثلة: «8 11» لشهر، «8 2026» للسنة، أو «8 شهور 8 11 12» للمقارنة. استبدل 8 بـ9 للربحية، وأضف اسم الفرع إذا كانت لك صلاحية عدة فروع." };
  if (!command) return { status: "ignored" as const, userName: user.name, reportKey: null, branch: null, source: null, text: "" };
  if (!canRunCommand(user, command))
    return { status: "denied" as const, userName: user.name, reportKey: command.report_key, branch: command.branch_id, source: null, text: "" };
  if (options.saveInteraction) try { await cancelBranchDialogue(phone); } catch { /* existing dialogue expires */ }
  if (command.report_key === "attendance_today") {
    const request = parseAttendanceRequest(commandText, tripoliDate());
    const result = request.menu ? { text: await attendanceOptionsMenu(), source: "Supabase HR" } :
      await buildTodayAttendanceReport(request.date, request.branchName);
    return { status: "success" as const, userName: user.name, reportKey: command.report_key,
      branch: command.branch_id, source: result.source, text: result.text };
  }
  const effectiveBranch = command.report_key === "branch_comparison" ? branchComparisonScope(commandText)?.id || command.branch_id : command.branch_id;
  const result = await runWhatsAppBranchReport(command.report_key, effectiveBranch, commandText);
  if (!result) throw new Error("نوع التقرير غير مدعوم.");
  let text = result.text + (result.document && command.report_key !== "customer_group_collections" ? "\nالأرقام معروضة بدون كسور بحذف الجزء العشري؛ القيم الأصلية محفوظة في النظام." : "");
  if (options.saveInteraction && "interactionContext" in result && result.interactionContext) {
    let saved = false;
    try { saved = await saveGroupContext({ sender: phone, command_phrase: command.phrase, ...(result.interactionContext as Omit<ReportContext, "expires_at" | "sender" | "command_phrase">) }); } catch { /* report is still available */ }
    text += saved ? "\nللتفاصيل أرسل «تفاصيل 1»، ولمقارنة مجموعة أرسل «قارن 1»، أو «قارن بالشهر الماضي» لكل المجموعات. الجلسة متاحة 30 دقيقة." :
      "\nتعذر تفعيل التفاعل لهذا التقرير. حاول طلب 10 لاحقًا.";
  }
  return { status: "success" as const, userName: user.name, reportKey: command.report_key,
    branch: effectiveBranch, source: result.source, text, document: result.document };
}

export async function sendWhatsAppText(to: string, body: string) {
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id) throw new Error("بيانات WhatsApp Cloud API غير مكتملة.");
  const response = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(id)}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "text", text: { body } }),
    cache: "no-store", signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`تعذر إرسال واتساب (HTTP ${response.status}).`);
}

export async function sendWhatsAppReport(to: string, body: string, report?: ReportExport) {
  for (const chunk of splitWhatsAppText(body)) await sendWhatsAppText(to, chunk);
  if (!report) return;
  const { createExcelReportFile, createPdfReportFile } = await import("@/lib/whatsapp-report-files");
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id) throw new Error("بيانات WhatsApp Cloud API غير مكتملة.");
  const sendFile = async (file: { fileName: string; mimeType: string; bytes: Uint8Array }) => {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("file", new Blob([new Uint8Array(file.bytes)], { type: file.mimeType }), file.fileName);
    const uploaded = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(id)}/media`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form,
      cache: "no-store", signal: AbortSignal.timeout(30000),
    });
    const media = await uploaded.json().catch(() => null);
    if (!uploaded.ok || typeof media?.id !== "string")
      throw new Error(`تعذر رفع ملف التقرير إلى واتساب (HTTP ${uploaded.status}).`);
    const sent = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(id)}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/^\+/, ""), ...(file.mimeType === "image/png"
        ? { type: "image", image: { id: media.id } }
        : { type: "document", document: { id: media.id, filename: file.fileName } }) }),
      cache: "no-store", signal: AbortSignal.timeout(30000),
    });
    if (!sent.ok) throw new Error(`تعذر إرسال ملف التقرير عبر واتساب (HTTP ${sent.status}).`);
  };
  if (report.key === "top_customer_debts" || report.key === "actual_debt_preview") {
    try {
      const { debtImage } = await import("@/lib/whatsapp-top-debt-image");
      await sendFile({ bytes: await debtImage(report), mimeType: "image/png", fileName: "top-debts.png" });
      return;
    } catch {
      if (report.key === "actual_debt_preview") {
        await sendWhatsAppText(to, "تعذر إرسال الصورة. اكتب PDF لطلب الملف.");
        return;
      }
      await sendWhatsAppText(to, "تعذر إرسال الصورة. بنحاول إرسال ملف PDF.").catch(() => {});
    }
  }
  let excelError: unknown;
  if (!report.formats || report.formats.includes("excel")) try { await sendFile(await createExcelReportFile(report)); }
  catch (error) { excelError = error; }
  if (!report.formats || report.formats.includes("pdf")) try { await sendFile(await createPdfReportFile(report)); }
  catch (error) { throw new ReportFileDeliveryError("PDF", error); }
  if (excelError) throw new ReportFileDeliveryError("Excel", excelError);
}
