import "server-only";
import { branchConnections, type ErpConnection } from "./erpnext-sales";

export const stockReports = ["Stock Balance", "Stock Ageing", "Stock Ledger"] as const;
export type StockReport = typeof stockReports[number];
export type StockRow = Record<string, string | number | null>;
export type StockResult = { columns: { fieldname: string; label: string }[]; rows: StockRow[]; branch: string; fetchedAt: string };

async function connection(branch: string | ErpConnection) {
  const config = typeof branch === "string" ? (await branchConnections()).find(item => item.id === branch) : branch;
  if (!config?.key || !config.secret) throw new Error("اتصال الفرع غير مهيأ.");
  const base = new URL(config.url);
  if (base.protocol !== "https:" || base.username || base.password) throw new Error("عنوان ERPNext غير صالح.");
  return { config, base };
}

export async function stockRequest(branch: string | ErpConnection, path: string, params: Record<string, string>, timeoutMs = 60000, reader?: import("./manager-debt-read").DebtReader) {
  const { config, base } = await connection(branch);
  const url = new URL(path, base);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await (reader ?? fetch)(url, { headers: { Authorization: `token ${config.key}:${config.secret}` },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`تعذر قراءة ERPNext (HTTP ${response.status}).`);
  return response.json();
}

export async function fetchStock(branch: string, report: string, from: string, to: string, warehouse: string, item: string): Promise<StockResult> {
  if (!stockReports.includes(report as StockReport)) throw new Error("التقرير غير صالح.");
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(from) || !validDate(to) || from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000)
    throw new Error("اختر فترة صحيحة لا تتجاوز سنة.");
  const { config } = await connection(branch);
  const filters: Record<string, unknown> = { company: config.company, to_date: to };
  if (report !== "Stock Ageing") filters.from_date = from;
  if (warehouse) filters.warehouse = warehouse;
  if (item) filters.item_code = item;
  if (report === "Stock Ageing") {
    filters.show_warehouse_wise_stock = 1;
    filters.range = "30,60,90,180";
  }
  const body = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
    report_name: report, filters: JSON.stringify(filters), ignore_prepared_report: "1",
  });
  const result = body.message;
  if (!Array.isArray(result?.columns) || !Array.isArray(result?.result)) throw new Error("استجابة التقرير غير صالحة.");
  const columns = result.columns.filter((column: Record<string, unknown>) => typeof column.fieldname === "string")
    .map((column: { fieldname: string; label: string }) => ({ fieldname: column.fieldname, label: column.label || column.fieldname }));
  // Stock Balance includes a final total row without an item code.
  const dataRows = report === "Stock Balance"
    ? result.result.filter((row: Record<string, unknown>) => Boolean(row.item_code))
    : result.result;
  const rows = dataRows.map((row: Record<string, unknown>) => Object.fromEntries(
    columns.map((column: { fieldname: string }) => {
      const value = row[column.fieldname];
      return [column.fieldname, typeof value === "number" || typeof value === "string" ? value : null];
    }),
  ));
  return { columns, rows, branch: config.name, fetchedAt: new Date().toISOString() };
}
