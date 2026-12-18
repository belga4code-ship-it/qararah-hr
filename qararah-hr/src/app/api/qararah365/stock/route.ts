import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchStock } from "@/lib/erpnext-stock";
import { fetchSalesReport } from "@/lib/erpnext-sales";
import { cachedQararahReport, reportCacheKey, reportFailureMessage } from "@/lib/qararah-report-cache";
import { salesFromDrive, stockFromDrive } from "@/lib/qararah-drive-fallback";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  try {
    const branch = query.get("branch") || "holding";
    const to = query.get("to") || "";
    const filters = { branch, to, from: query.get("from") || "", report: query.get("report") || "Stock Balance",
      warehouse: query.get("warehouse") || "", item: query.get("item") || "", mode: query.get("mode") || "" };
    const load = (): Promise<object> => filters.mode === "velocity"
      ? fetchSalesReport({ branch, from: query.get("from") || "", to, group: "Item", measure: "Quantity" })
      : fetchStock(branch, query.get("report") || "Stock Balance", query.get("from") || "", to,
        query.get("warehouse") || "", query.get("item") || "");
    const result = await cachedQararahReport(reportCacheKey("stock", filters), query.get("refresh") === "1", load,
      () => filters.mode === "velocity"
        ? salesFromDrive({ branch, from: filters.from, to, group: "Item", measure: "Quantity" })
        : stockFromDrive(branch, filters.from, to, filters.report, filters.warehouse, filters.item),
      query.get("source") === "drive");
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return Response.json({ error: reportFailureMessage(error, "تعذر جلب المخزون. تحقق من اتصال ERPNext وصلاحيات التقرير.") }, { status: 502 });
  }
}
