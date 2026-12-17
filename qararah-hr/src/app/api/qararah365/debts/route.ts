import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchDebts } from "@/lib/erpnext-debts";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  try {
    const filters = { branch: query.get("branch") || "holding", date: query.get("date") || "" };
    const report = await cachedQararahReport(reportCacheKey("debts-v2", filters), query.get("refresh") === "1",
      () => fetchDebts(filters.branch, filters.date));
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "تعذر جلب الذمم. تحقق من الاتصال وصلاحيات التقرير." }, { status: 502 });
  }
}
