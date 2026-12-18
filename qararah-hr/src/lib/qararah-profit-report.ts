import "server-only";
import { stockRequest } from "@/lib/erpnext-stock";
import { branchConnections, validateSalesFilters } from "@/lib/erpnext-sales";

export type ProfitReport = {
  branch: string; from: string; to: string; group: string; fetchedAt: string;
  columns: { fieldname: string; label: string }[];
  rows: Record<string, string | number | null>[];
};
export async function fetchProfitReport(branch: string, from: string, to: string, group: string): Promise<ProfitReport> {
  validateSalesFilters({ branch, from, to, group: "Item", measure: "Value" });
  if (!["Item Code", "Item Group", "Customer", "Customer Group", "Invoice"].includes(group))
    throw new Error("تجميع غير صالح.");
  const config = (await branchConnections()).find(b => b.id === branch);
  if (!config) throw new Error("الفرع غير متاح.");
  const body = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
    report_name: "Gross Profit", ignore_prepared_report: "1",
    filters: JSON.stringify({ company: config.company, from_date: from, to_date: to, group_by: group, include_returned_invoices: 1 }),
  }, 90000);
  const report = body.message;
  if (!Array.isArray(report?.columns) || !Array.isArray(report?.result)) throw new Error("استجابة التقرير غير صالحة.");
  const columns = report.columns.filter((c: Record<string, unknown>) => typeof c.fieldname === "string")
    .map((c: { fieldname: string; label: string }) => ({ fieldname: c.fieldname, label: c.label || c.fieldname }));
  const rows = report.result.map((r: Record<string, unknown>) => Object.fromEntries(columns.map((c: { fieldname: string }) => {
    const value = r[c.fieldname];
    return [c.fieldname, typeof value === "string" || typeof value === "number" ? value : null];
  })));
  return { branch: config.name, from, to, group, fetchedAt: new Date().toISOString(), columns, rows };
}
