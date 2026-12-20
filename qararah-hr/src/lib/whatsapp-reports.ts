import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { tripoliDate } from "@/lib/qararah-exchange";
import { fetchSalesReport } from "@/lib/erpnext-sales";
import { fetchProfitReport } from "@/lib/qararah-profit-report";
import { fetchDebts } from "@/lib/erpnext-debts";
import { fetchPayables } from "@/lib/erpnext-payables";
import { fetchStock } from "@/lib/erpnext-stock";
import { fetchInventoryBranch } from "@/lib/inventory-analysis-source";
import { analyzeInventory } from "@/lib/inventory-analysis";
import { salesFromDrive, debtsFromDrive, payablesFromDrive, stockFromDrive } from "@/lib/qararah-drive-fallback";
import { reportBranches, canRunCommand, helpMenu, isHelpCommand, needsBranchSelection, normalizeCommand, normalizePhone, parseCustomerGroupCommand, resolveReportCommand, topDebtorsByCurrency } from "@/lib/whatsapp-report-policy";
import { customerGroupPeriod, customerGroupProfitRanking, customerGroupSalesRanking, dormantItemsByUnit, previousMonthToDate, salesTotal, shiftMonthClamped, stockValue } from "@/lib/whatsapp-report-metrics";
import type { ReportExport, ReportCell } from "@/lib/whatsapp-report-export";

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
const money = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 }).format(value);

async function salesPeriod(branch: string, from: string, to: string) {
  const filters = { branch, from, to, group: "Item Group", measure: "Value" };
  const result = await withFallback(() => fetchSalesReport(filters), () => salesFromDrive(filters));
  return { ...result, total: salesTotal(result.data.rows) };
}

export async function buildCustomerGroupSalesReport(branch: string, year: number | null, month: number | null = null) {
  assertErpAccess();
  const { from, to } = customerGroupPeriod(tripoliDate(), year, month);
  const data = await fetchSalesReport({ branch, from, to, group: "Customer Group", measure: "Value" });
  const ranked = customerGroupSalesRanking(data.rows);
  if (!ranked.length) throw new Error("لا توجد مبيعات لمجموعات العملاء في الفترة المحددة.");
  const total = ranked.reduce((sum, row) => sum + row.amount, 0);
  const lines = [`📈 تحليل المبيعات حسب مجموعة العميل — ${data.branchName}`,
    `الفترة: ${from} إلى ${to}`, `إجمالي المبيعات: ${money(total)} بعملة الشركة`,
    `المجموعات مرتبة حسب مبيعاتها المباشرة:`];
  ranked.slice(0, 20).forEach((row, index) => lines.push(`${index + 1}. ${row.name}: ${money(row.amount)}`));
  if (ranked.length > 20) lines.push(`و${ranked.length - 20} مجموعة أخرى في الملفين.`);
  lines.push(`المصدر: ERPNext · آخر تحديث: ${data.fetchedAt}`);
  const document: ReportExport = { key: "customer_group_sales", branchId: branch,
    title: "تحليل المبيعات حسب مجموعة العميل", branch: data.branchName, period: `${from} — ${to}`,
    source: "ERPNext", updatedAt: data.fetchedAt,
    summary: [`إجمالي المبيعات: ${money(total)} بعملة الشركة`, `عدد المجموعات ذات المبيعات: ${ranked.length}`],
    columns: ["الترتيب", "مجموعة العميل", "المبيعات بعملة الشركة"],
    rows: ranked.map((row, index) => [index + 1, row.name, row.amount]),
    notes: ["مبيعات المجموعة الرئيسية لا تشمل مبيعات مجموعاتها الفرعية؛ لا تُحسب المبالغ مرتين."] };
  return { text: lines.join("\n"), source: "ERPNext", document };
}

export async function buildCustomerGroupProfitReport(branch: string, year: number | null, month: number | null = null) {
  assertErpAccess();
  const { from, to } = customerGroupPeriod(tripoliDate(), year, month);
  const data = await fetchProfitReport(branch, from, to, "Customer Group");
  const ranked = customerGroupProfitRanking(data.rows);
  if (!ranked.length) throw new Error("لا توجد بيانات ربحية لمجموعات العملاء في الفترة المحددة.");
  const currencies = [...new Set(ranked.map(row => row.currency))];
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
    notes: ["الترتيب من أعلى ربح إجمالي إلى أقل ربح داخل كل عملة. لا تُجمع العملات المختلفة."] };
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
    notes: ["الترتيب من الأكبر إلى الأقل داخل كل وحدة قياس. استُبعدت الأصناف حديثة التوفر والبيانات غير المؤكدة."] };
  return { text: lines.join("\n"), source, document };
}

export async function buildBranchComparisonReport() {
  assertErpAccess();
  const today = tripoliDate();
  const from = `${today.slice(0, 7)}-01`;
  const branches = reportBranches.filter(branch => branch.id !== "holding");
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
    const top = [...rows].sort((a, b) => (stockValue(b) || 0) - (stockValue(a) || 0)).slice(0, 10);
    lines.push(valued.length === rows.length ? "أعلى 10 أرصدة بالقيمة:" : "أول 10 أرصدة ظاهرة:");
    for (const row of top) lines.push(`• ${String(row.item_name || row.item_code)}: ${money(Number(row.bal_qty ?? row.actual_qty))} ${String(row.stock_uom || "")}${valued.length === rows.length ? ` · ${money(stockValue(row)!)}` : ""}`);
  }
  lines.push(`المصدر: ${stock.source} · آخر تحديث: ${stock.savedAt}`);
  const sorted = [...rows].sort((a, b) => (stockValue(b) || 0) - (stockValue(a) || 0));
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
    notes: ["يضم الجدول أعلى 20 مدينًا لكل عملة؛ لا تُجمع العملات في إجمالي واحد."] };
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

export async function evaluateReportRequest(sender: string, phrase: string) {
  const db = createAdminClient();
  const phone = normalizePhone(sender);
  const commandText = normalizeCommand(phrase);
  const { data: user, error: userError } = await db.from("whatsapp_report_users").select("name,branch_id,enabled,allowed_commands")
    .eq("phone", phone || "invalid").maybeSingle();
  if (userError) throw userError;
  if (!user?.enabled) return { status: "denied" as const, userName: null, reportKey: null, branch: null, source: null, text: "" };
  const { data: commands, error: commandError } = await db.from("whatsapp_report_commands")
    .select("phrase,report_key,branch_id,enabled").eq("enabled", true);
  if (commandError) throw commandError;
  if (isHelpCommand(commandText)) {
    const text = helpMenu(user, commands || []);
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null, source: null, text };
  }
  const command = resolveReportCommand(user, commandText, commands || []);
  if (!command && needsBranchSelection(user, commandText))
    return { status: "success" as const, userName: user.name, reportKey: "help", branch: null,
      source: null, text: "اذكر اسم الفرع مع الطلب. مثال: «1 السبعة» للمخزون أو «8 السبعة شهر 11» لمبيعات مجموعات العملاء. أرسل «مساعدة» لعرض كل الخيارات." };
  if (!command) return { status: "ignored" as const, userName: user.name, reportKey: null, branch: null, source: null, text: "" };
  if (!canRunCommand(user, command))
    return { status: "denied" as const, userName: user.name, reportKey: command.report_key, branch: command.branch_id, source: null, text: "" };
  const groupPeriod = parseCustomerGroupCommand(commandText);
  const result = command.report_key === "branch_manager" ? await buildBranchManagerReport(command.branch_id) :
    command.report_key === "stock" ? await buildStockReport(command.branch_id) :
    command.report_key === "receivables" ? await buildReceivablesReport(command.branch_id) :
    command.report_key === "sales_today" ? await buildSalesTodayReport(command.branch_id) :
    command.report_key === "sales_month" ? await buildSalesMonthReport(command.branch_id) :
    command.report_key === "stagnant_stock" ? await buildStagnantStockReport(command.branch_id) :
    command.report_key === "branch_comparison" ? await buildBranchComparisonReport() :
    command.report_key === "customer_group_sales" ? await buildCustomerGroupSalesReport(command.branch_id, groupPeriod?.year ?? null, groupPeriod?.month ?? null) :
    command.report_key === "customer_group_profit" ? await buildCustomerGroupProfitReport(command.branch_id, groupPeriod?.year ?? null, groupPeriod?.month ?? null) : null;
  if (!result) throw new Error("نوع التقرير غير مدعوم.");
  return { status: "success" as const, userName: user.name, reportKey: command.report_key,
    branch: command.branch_id, source: result.source, text: result.text, document: result.document };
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
  const files = report ? await import("@/lib/whatsapp-report-files").then(module => module.createReportFiles(report)) : null;
  await sendWhatsAppText(to, body);
  if (!files) return;
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id) throw new Error("بيانات WhatsApp Cloud API غير مكتملة.");
  for (const file of [files.pdf, files.excel]) {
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
      body: JSON.stringify({ messaging_product: "whatsapp", to: to.replace(/^\+/, ""), type: "document",
        document: { id: media.id, filename: file.fileName } }),
      cache: "no-store", signal: AbortSignal.timeout(30000),
    });
    if (!sent.ok) throw new Error(`تعذر إرسال ملف التقرير عبر واتساب (HTTP ${sent.status}).`);
  }
}
