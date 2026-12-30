import "server-only";
import { branchConnections } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { tripoliDate } from "./qararah-exchange";
import type { SyncDataset } from "./qararah-sync-datasets";

export function syncMonthRange(month: string) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || month > tripoliDate().slice(0, 7))
    throw new Error("اختر شهراً صحيحاً لا يتجاوز الشهر الحالي.");
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const from = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  return { from, to: lastDay > tripoliDate() ? tripoliDate() : lastDay };
}

export async function checkErpSyncConnection(branch: string) {
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.key || !config.secret || !config.company) throw new Error("اتصال الفرع غير مهيأ.");
  const started = Date.now();
  if (branch === "misrata_cut" || branch === "misrata_cut_new") {
    const company = await stockRequest(config, "/api/resource/Company/" + encodeURIComponent(config.company), {}, 15000);
    if (company.data?.name !== config.company || !company.data.default_currency)
      throw new Error("تعذر التحقق من اسم شركة المصنع وعملتها في ERPNext.");
    return { branch, responseMs: Date.now() - started };
  }
  const body = await stockRequest(branch, "/api/method/frappe.auth.get_logged_user", {}, 15000);
  if (typeof body.message !== "string" || !body.message) throw new Error("فشل التحقق من حساب ERPNext.");
  return { branch: config.id, responseMs: Date.now() - started };
}

async function runReport(branch: string, reportName: string, filters: Record<string, unknown>, timeout = 90000) {
  const body = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
    report_name: reportName, ignore_prepared_report: "1", filters: JSON.stringify(filters),
  }, timeout);
  if (!Array.isArray(body.message?.result) || !Array.isArray(body.message?.columns))
    throw new Error("لم يرجع ERPNext بيانات التقرير المطلوبة.");
  return body.message as { result: unknown[]; columns: unknown[]; [key: string]: unknown };
}

async function salesInvoices(branch: string, company: string, from: string, to: string) {
  const filters = [["Sales Invoice", "company", "=", company], ["Sales Invoice", "docstatus", "=", 1],
    ["Sales Invoice", "posting_date", ">=", from], ["Sales Invoice", "posting_date", "<=", to]];
  const rows: Record<string, unknown>[] = [];
  const pageSize = 500;
  for (let offset = 0; offset <= 20000; offset += pageSize) {
    const body = await stockRequest(branch, "/api/resource/Sales%20Invoice", {
      fields: JSON.stringify(["name", "posting_date", "customer", "grand_total", "currency", "is_return"]),
      filters: JSON.stringify(filters), order_by: "posting_date asc, name asc",
      limit_page_length: String(pageSize), limit_start: String(offset),
    }, 60000);
    if (!Array.isArray(body.data)) throw new Error("استجابة فواتير البيع غير صالحة.");
    rows.push(...body.data);
    if (body.data.length < pageSize) return rows;
  }
  throw new Error("عدد الفواتير كبير لهذا الشهر؛ لا يمكن حفظ نسخة ناقصة. قسم الفترة أولاً.");
}

async function stockLedgerEntries(branch: string, company: string, from: string, to: string) {
  const rows: Record<string, unknown>[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const body = await stockRequest(branch, "/api/resource/Stock%20Ledger%20Entry", {
      fields: JSON.stringify(["name", "item_code", "warehouse", "actual_qty", "posting_date", "posting_time",
        "voucher_type", "voucher_no", "is_cancelled", "qty_after_transaction"]),
      filters: JSON.stringify([["company", "=", company], ["posting_date", ">=", from],
        ["posting_date", "<=", to], ["is_cancelled", "=", 0]]),
      order_by: "posting_date asc, posting_time asc, name asc",
      limit_page_length: String(pageSize), limit_start: String(offset),
    }, 60000);
    if (!Array.isArray(body.data)) throw new Error("استجابة حركات المخزون غير صالحة.");
    rows.push(...body.data);
    if (body.data.length < pageSize) return rows;
  }
  throw new Error("حركات المخزون تتجاوز حد النسخ؛ لا يمكن حفظ نسخة ناقصة.");
}

export async function buildErpReportSnapshot(branch: string, month: string, dataset: SyncDataset) {
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.key || !config.secret || !config.company) throw new Error("اتصال الفرع غير مهيأ.");
  const { from, to } = syncMonthRange(month);
  const baseFilters = { company: config.company, from_date: from, to_date: to };
  let reportName: string;
  let data: unknown;
  let rowCount: number;
  switch (dataset) {
    case "sales_items": {
      reportName = "Sales Analytics";
      const filters = { ...baseFilters, tree_type: "Item", doc_type: "Sales Invoice", range: "Monthly",
        curves: "all", show_aggregate_value_from_subsidiary_companies: 0 };
      const value = await runReport(branch, reportName, { ...filters, value_quantity: "Value" });
      const quantity = await runReport(branch, reportName, { ...filters, value_quantity: "Quantity" });
      data = { value, quantity };
      rowCount = value.result.length;
      break;
    }
    case "sales_groups":
      reportName = "Sales Analytics";
      data = await runReport(branch, reportName, { ...baseFilters, tree_type: "Item Group", value_quantity: "Value",
        doc_type: "Sales Invoice", range: "Monthly", curves: "all", show_aggregate_value_from_subsidiary_companies: 0 });
      rowCount = (data as { result: unknown[] }).result.length;
      break;
    case "sales_invoices":
      reportName = "Sales Invoice";
      data = await salesInvoices(branch, config.company, from, to);
      rowCount = (data as unknown[]).length;
      break;
    case "customer_ledger":
      reportName = "Garrara Customer Ledger Summary";
      data = await runReport(branch, reportName, { ...baseFilters, from_date: `${month.slice(0, 4)}-01-01` });
      rowCount = (data as { result: unknown[] }).result.length;
      break;
    case "supplier_ledger":
      reportName = "Garrara Supplier Ledger Summary";
      data = await runReport(branch, reportName, { ...baseFilters, from_date: `${month.slice(0, 4)}-01-01` });
      rowCount = (data as { result: unknown[] }).result.length;
      break;
    case "stock_balance":
      reportName = "Stock Balance";
      data = await runReport(branch, reportName, { ...baseFilters, include_zero_stock_items: 1 });
      rowCount = (data as { result: unknown[] }).result.length;
      break;
    case "stock_ledger":
      reportName = "Stock Ledger Entry";
      data = await stockLedgerEntries(branch, config.company, from, to);
      rowCount = (data as unknown[]).length;
      break;
    case "sales_register":
      reportName = "Item-wise Sales Register";
      data = await runReport(branch, reportName, baseFilters, 120000);
      rowCount = (data as { result: unknown[] }).result.length;
      break;
    case "gross_profit":
      reportName = "Gross Profit";
      data = await runReport(branch, reportName, { ...baseFilters, group_by: "Item Code", include_returned_invoices: 1 }, 120000);
      rowCount = (data as { result: unknown[] }).result.length;
      break;
  }
  return { format: "qararah365-report-snapshot", schema: 1, branch: config.id, branchName: config.name,
    company: config.company, dataset, reportName, month, from, to, fetchedAt: new Date().toISOString(),
    rowCount, data };
}

export type ErpReportSnapshot = Awaited<ReturnType<typeof buildErpReportSnapshot>>;
