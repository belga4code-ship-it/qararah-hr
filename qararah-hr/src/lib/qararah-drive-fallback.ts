import "server-only";
import { listErpSyncFiles, readErpSyncSnapshot } from "./google-drive-erp";
import type { ErpReportSnapshot } from "./erp-report-sync";
import type { SyncDataset } from "./qararah-sync-datasets";
import { branchConnections, type SalesFilters, type SalesReport } from "./erpnext-sales";
import type { ProfitReport } from "./qararah-profit-report";
import type { PayablesReport, PayableRow } from "./erpnext-payables";
import type { DebtReport, DebtRow } from "./erpnext-debts";
import type { StockResult } from "./erpnext-stock";

type ReportBody = { columns: Record<string, unknown>[]; result: Record<string, unknown>[] };
export type DriveFallback<T> = { payload: T; snapshot: ErpReportSnapshot; fileId: string };

function reportBody(value: unknown): ReportBody {
  if (!value || typeof value !== "object" || !Array.isArray((value as ReportBody).columns) ||
      !Array.isArray((value as ReportBody).result)) throw new Error("نسخة Drive لا تحتوي على صفوف التقرير المطلوبة.");
  return value as ReportBody;
}

function columns(body: ReportBody) {
  return body.columns.filter(column => typeof column.fieldname === "string")
    .map(column => ({ fieldname: String(column.fieldname), label: String(column.label || column.fieldname),
      fieldtype: String(column.fieldtype || "") }));
}

function cleanRows(body: ReportBody) {
  const fields = columns(body).map(column => column.fieldname);
  return body.result.map(source => {
    const row: Record<string, string | number | null> = {};
    for (const field of fields) {
      const value = source[field];
      row[field] = typeof value === "string" || typeof value === "number" ? value : null;
    }
    if (typeof source.indent === "number") row.indent = source.indent;
    return row;
  });
}

export async function driveSnapshot(branch: string, dataset: SyncDataset, from: string, to: string): Promise<DriveFallback<ErpReportSnapshot>> {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(from) || !/^20\d{2}-\d{2}-\d{2}$/.test(to) || from > to)
    throw new Error("الفترة المطلوبة غير صالحة.");
  if (from.slice(0, 7) !== to.slice(0, 7))
    throw new Error("نسخ Drive شهرية؛ الفترة المطلوبة تتجاوز شهراً. اختر شهراً واحداً أو انتظر ERPNext.");
  const company = (await branchConnections()).find(item => item.id === branch)?.company;
  if (!company) throw new Error("الفرع غير مهيأ.");
  const files = (await listErpSyncFiles(from.slice(0, 7)))
    .filter(file => file.branch === branch && file.dataset === dataset && file.verified)
    .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  if (!files.length) throw new Error("لا توجد نسخة سليمة لهذا الفرع ونوع التقرير والفترة في Google Drive.");
  for (const file of files) {
    try {
      const snapshot = await readErpSyncSnapshot(file.id);
      if (snapshot.from === from && snapshot.to === to && snapshot.branch === branch &&
          snapshot.dataset === dataset && snapshot.company === company)
        return { payload: snapshot, snapshot, fileId: file.id };
    } catch { /* Try the next verified file if this one became unreadable. */ }
  }
  throw new Error("نسخ Drive المتاحة لا تغطي الفترة المطلوبة كاملة؛ لا يمكن عرض أرقام ناقصة كتقرير كامل.");
}

export async function salesFromDrive(filters: SalesFilters): Promise<DriveFallback<SalesReport>> {
  const branch = filters.branch || "enbaak";
  if (!(["Item", "Item Group"].includes(filters.group)))
    throw new Error("نسخة Drive لا تحتوي على تحليل المبيعات بهذا التجميع.");
  if (filters.group === "Item Group" && filters.measure !== "Value")
    throw new Error("نسخة Drive لا تحتوي على كميات مجموعات الأصناف.");
  const found = await driveSnapshot(branch, filters.group === "Item" ? "sales_items" : "sales_groups", filters.from, filters.to);
  const raw = filters.group === "Item" ? (found.snapshot.data as { value: unknown; quantity: unknown })?.[filters.measure === "Quantity" ? "quantity" : "value"] : found.snapshot.data;
  const body = reportBody(raw);
  const rows = cleanRows(body);
  if (filters.group === "Item") {
    if (filters.measure === "Quantity") for (const row of rows) row.sales_quantity = row.total;
    else {
      const quantities = cleanRows(reportBody((found.snapshot.data as { quantity: unknown }).quantity));
      const byCode = new Map(quantities.map(row => [String(row.entity), row.total]));
      for (const row of rows) row.sales_quantity = byCode.get(String(row.entity)) ?? null;
    }
  }
  return { ...found, payload: { company: found.snapshot.company, branchName: found.snapshot.branchName,
    columns: columns(body), rows, fetchedAt: found.snapshot.fetchedAt, responseMs: 0, filters } };
}

export async function invoicesFromDrive(branch: string, from: string, to: string) {
  const found = await driveSnapshot(branch, "sales_invoices", from, to);
  if (!Array.isArray(found.snapshot.data) || found.snapshot.data.length !== found.snapshot.rowCount)
    throw new Error("نسخة الفواتير غير مكتملة.");
  const rows = (found.snapshot.data as Record<string, unknown>[]).filter(row => Number(row.is_return) !== 1)
    .sort((a, b) => String(b.posting_date).localeCompare(String(a.posting_date)));
  return { ...found, payload: { rows: rows.slice(0, 30), count: rows.length, fetchedAt: found.snapshot.fetchedAt } };
}

export async function profitFromDrive(branch: string, from: string, to: string, group: string): Promise<DriveFallback<ProfitReport>> {
  if (group !== "Item Code") throw new Error("نسخة Drive تحتوي على الربحية حسب الصنف فقط.");
  const found = await driveSnapshot(branch, "gross_profit", from, to);
  const body = reportBody(found.snapshot.data);
  return { ...found, payload: { branch: found.snapshot.branchName, from, to, group,
    fetchedAt: found.snapshot.fetchedAt, columns: columns(body), rows: cleanRows(body) } };
}

export async function stockFromDrive(branch: string, from: string, to: string, report: string,
  warehouse: string, item: string): Promise<DriveFallback<StockResult>> {
  if (report !== "Stock Balance") throw new Error("نسخة Drive تحتوي على رصيد المخزون فقط.");
  const found = await driveSnapshot(branch, "stock_balance", from, to);
  const body = reportBody(found.snapshot.data);
  const rows = cleanRows(body).filter(row => row.item_code && (!warehouse || row.warehouse === warehouse) &&
    (!item || row.item_code === item));
  return { ...found, payload: { columns: columns(body), rows, branch: found.snapshot.branchName,
    fetchedAt: found.snapshot.fetchedAt } };
}

export async function payablesFromDrive(branch: string, date: string): Promise<DriveFallback<PayablesReport>> {
  const found = await driveSnapshot(branch, "supplier_ledger", `${date.slice(0, 7)}-01`, date);
  const bySupplier = new Map<string, PayableRow>();
  for (const source of reportBody(found.snapshot.data).result) {
    const supplier = String(source.party || "").trim();
    if (!supplier) continue;
    const currency = String(source.account_currency || source.currency || "عملة غير محددة");
    const balance = Number(source.closing_balance_in_account_currency ?? source.closing_balance);
    if (!Number.isFinite(balance) || balance === 0) continue;
    const id = `${supplier}|${currency}`;
    const existing = bySupplier.get(id);
    if (existing) existing.balance += balance;
    else bySupplier.set(id, { id, supplier, name: String(source.supplier_name || source.party_name || supplier),
      group: String(source.supplier_group || "غير محدد"), balance, currency,
      lastPayment: typeof source.latest_payment_date === "string" ? source.latest_payment_date : null });
  }
  return { ...found, payload: { rows: [...bySupplier.values()].filter(row => row.balance !== 0), date,
    branch: found.snapshot.branchName, branchId: branch, fetchedAt: found.snapshot.fetchedAt } };
}

export async function debtsFromDrive(branch: string, date: string): Promise<DriveFallback<DebtReport>> {
  const found = await driveSnapshot(branch, "customer_ledger", `${date.slice(0, 7)}-01`, date);
  const rows: DebtRow[] = [];
  const customerCredits: DebtReport["customerCredits"] = [];
  for (const source of reportBody(found.snapshot.data).result) {
    const code = String(source.party || "").trim();
    if (!code) continue;
    const balance = Number(source.closing_balance_in_account_currency ?? source.closing_balance);
    if (!Number.isFinite(balance) || balance === 0) continue;
    const currency = String(source.account_currency || source.currency || "عملة غير محددة");
    const id = `${code}|${currency}`;
    const name = String(source.customer_name || source.party_name || code);
    const group = String(source.customer_group || "غير محدد");
    if (balance < 0) { customerCredits.push({ id, name, group, currency, balance: -balance }); continue; }
    const lastPayment = typeof source.latest_payment_date === "string" ? source.latest_payment_date : null;
    const daysSincePayment = lastPayment && /^\d{4}-\d{2}-\d{2}$/.test(lastPayment)
      ? Math.max(0, Math.floor((Date.parse(date) - Date.parse(lastPayment)) / 86400000)) : null;
    rows.push({ id, name, group, currency, balance, customerCode: code, phone: null,
      sales: Number(source.invoiced_amount) || 0, active: false, lastPayment,
      lastAmount: source.latest_payment_amount == null ? null : Number(source.latest_payment_amount),
      daysSincePayment, overdue: null, age: null, aging: [] });
  }
  return { ...found, payload: { rows, customerCredits, customers: [], date, branch: found.snapshot.branchName,
    branchId: branch, fetchedAt: found.snapshot.fetchedAt, agingAvailable: false, activityAvailable: false,
    directoryAvailable: false } };
}
