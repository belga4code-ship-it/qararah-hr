import "server-only";
import { branchConnections, validateSalesFilters } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";

export type PayableRow = {
  id: string;
  supplier: string;
  name: string;
  group: string;
  balance: number;
  currency: string;
  lastPayment: string | null;
};

export type PayablesReport = {
  rows: PayableRow[];
  date: string;
  branch: string;
  branchId: string;
  fetchedAt: string;
};

export async function fetchPayables(branch: string, date: string): Promise<PayablesReport> {
  validateSalesFilters({ branch, from: date.slice(0, 4) + "-01-01", to: date, group: "Item", measure: "Value" });
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.key || !config.secret) throw new Error("اتصال الفرع غير مهيأ.");
  const body = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
    report_name: "Garrara Supplier Ledger Summary",
    ignore_prepared_report: "1",
    filters: JSON.stringify({ company: config.company, from_date: date.slice(0, 4) + "-01-01", to_date: date }),
  }, 60000);
  if (!Array.isArray(body.message?.result)) throw new Error("استجابة ذمم الموردين غير صالحة.");
  const bySupplier = new Map<string, PayableRow>();
  for (const source of body.message.result as Record<string, unknown>[]) {
    const supplier = String(source.party || "").trim();
    if (!supplier) continue;
    const accountCurrency = String(source.account_currency || "").trim();
    const currency = accountCurrency || String(source.currency || "").trim() || "عملة غير محددة";
    const value = source.closing_balance_in_account_currency != null
      ? source.closing_balance_in_account_currency : source.closing_balance;
    const balance = Number(value);
    if (!Number.isFinite(balance) || balance === 0) continue;
    const id = `${supplier}|${currency}`;
    const existing = bySupplier.get(id);
    if (existing) {
      existing.balance += balance;
    } else {
      bySupplier.set(id, { id, supplier,
        name: String(source.supplier_name || source.party_name || supplier),
        group: String(source.supplier_group || "غير محدد"), balance, currency,
        lastPayment: typeof source.latest_payment_date === "string" ? source.latest_payment_date : null });
    }
  }
  return { rows: [...bySupplier.values()].filter(row => row.balance !== 0),
    date, branch: config.name, branchId: branch, fetchedAt: new Date().toISOString() };
}
