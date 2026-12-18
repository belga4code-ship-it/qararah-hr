import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchSalesReport, validateSalesFilters } from "@/lib/erpnext-sales";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";
import { salesFromDrive } from "@/lib/qararah-drive-fallback";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح بعرض التقارير المالية." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const filters = { from: params.get("from") || "", to: params.get("to") || "",
    group: params.get("group") || "", measure: params.get("measure") || "", branch: params.get("branch") || "enbaak" };
  try { validateSalesFilters(filters); }
  catch (error) { return Response.json({ error: (error as Error).message }, { status: 400 }); }
  try {
    const result = await cachedQararahReport(reportCacheKey("sales", filters), params.get("refresh") === "1",
      () => fetchSalesReport(filters), () => salesFromDrive(filters), params.get("source") === "drive");
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return Response.json({ error: (error as Error).message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
