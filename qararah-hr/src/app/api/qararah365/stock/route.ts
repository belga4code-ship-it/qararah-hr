import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchStock } from "@/lib/erpnext-stock";
import { fetchSalesReport } from "@/lib/erpnext-sales";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";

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
    const result = await cachedQararahReport(reportCacheKey("stock", filters), query.get("refresh") === "1", load);
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "تعذر جلب المخزون. تحقق من اتصال ERPNext وصلاحيات التقرير." }, { status: 502 });
  }
}
