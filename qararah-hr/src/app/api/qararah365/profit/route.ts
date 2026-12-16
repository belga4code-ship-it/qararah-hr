import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchProfitReport } from "@/lib/qararah-profit-report";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const filters = { branch: query.get("branch") || "holding", from: query.get("from") || "",
    to: query.get("to") || "", group: query.get("group") || "Item Code" };
  try {
    const report = await cachedQararahReport(reportCacheKey("profit", filters), query.get("refresh") === "1",
      () => fetchProfitReport(filters.branch, filters.from, filters.to, filters.group));
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "تعذر جلب تقرير الربح الإجمالي. تحقق من الفترة واتصال ERPNext." }, { status: 502 });
  }
}
