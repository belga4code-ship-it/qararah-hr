import "server-only";
import { stockRequest } from "@/lib/erpnext-stock";

export async function financialReport(branch: string, company: string, from: string, to: string) {
  const body = await stockRequest(
    branch,
    "/api/method/frappe.desk.query_report.run",
    {
      report_name: "Profit and Loss Statement",
      ignore_prepared_report: "1",
      filters: JSON.stringify({
        company,
        filter_based_on: "Date Range",
        period_start_date: from,
        period_end_date: to,
        periodicity: "Monthly",
        accumulated_values: 0,
      }),
    },
    90000,
  );
  const result = body.message;
  if (
    !Array.isArray(result?.columns) ||
    !Array.isArray(result?.result) ||
    !result.columns.some((column: { fieldname?: string }) => column.fieldname === "total")
  )
    throw new Error("تقرير الأرباح والخسائر لم يُرجع إجمالي الفترة المتوقع.");
  const summary = (Array.isArray(result.report_summary) ? result.report_summary : [])
    .filter(
      (row: Record<string, unknown>) =>
        typeof row.label === "string" && typeof row.value === "number" && Number.isFinite(row.value),
    )
    .map((row: Record<string, unknown>) => ({
      label: String(row.label),
      value: Number(row.value),
      currency: typeof row.currency === "string" ? row.currency : "",
    }));
  return { result, summary: summary as { label: string; value: number; currency: string }[] };
}
