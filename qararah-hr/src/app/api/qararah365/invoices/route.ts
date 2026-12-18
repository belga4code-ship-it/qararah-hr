import { canViewQararahReports } from "@/lib/qararah-report-access";
import { branchConnections, validateSalesFilters } from "@/lib/erpnext-sales";
import { stockRequest } from "@/lib/erpnext-stock";
import { cachedQararahReport, reportCacheKey, reportFailureMessage } from "@/lib/qararah-report-cache";
import { invoicesFromDrive } from "@/lib/qararah-drive-fallback";

export const maxDuration = 120;

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const branch = params.get("branch") || "holding";
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  try { validateSalesFilters({ branch, from, to, group: "Item", measure: "Value" }); }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  const company = (await branchConnections()).find(item => item.id === branch)?.company;
  if (!company) return Response.json({ error: "الفرع غير مهيأ." }, { status: 400 });
  const filters = [["Sales Invoice", "company", "=", company], ["Sales Invoice", "docstatus", "=", 1],
    ["Sales Invoice", "is_return", "=", 0], ["Sales Invoice", "posting_date", ">=", from],
    ["Sales Invoice", "posting_date", "<=", to]];
  try {
    const result = await cachedQararahReport(reportCacheKey("invoices", { branch, from, to }),
      params.get("refresh") === "1", async () => {
        const list = await stockRequest(branch, "/api/resource/Sales%20Invoice", {
          fields: JSON.stringify(["name", "posting_date", "customer", "grand_total", "currency"]),
          filters: JSON.stringify(filters), order_by: "posting_date desc", limit_page_length: "30",
        });
        const count = await stockRequest(branch, "/api/method/frappe.client.get_count", {
          doctype: "Sales Invoice", filters: JSON.stringify(filters),
        });
        if (!Array.isArray(list.data) || !Number.isFinite(Number(count.message))) throw new Error("استجابة الفواتير غير صالحة.");
        return { rows: list.data, count: Number(count.message), fetchedAt: new Date().toISOString() };
      }, () => invoicesFromDrive(branch, from, to), params.get("source") === "drive");
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "تأخرت استجابة فواتير ERPNext. أعد المحاولة أو اختر فترة أقصر."
      : "تعذر قراءة الفواتير. تحقق من الاتصال وصلاحيات القراءة.";
    return Response.json({ error: reportFailureMessage(error, message) }, { status: 502 });
  }
}
