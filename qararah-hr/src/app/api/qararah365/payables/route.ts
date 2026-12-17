import { canViewQararahReports } from "@/lib/qararah-report-access";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";
import { fetchPayables } from "@/lib/erpnext-payables";

export const maxDuration = 90;

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const filters = { branch: query.get("branch") || "holding", date: query.get("date") || "" };
  try {
    const result = await cachedQararahReport(reportCacheKey("payables", filters), query.get("refresh") === "1",
      () => fetchPayables(filters.branch, filters.date));
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "تأخر تقرير ذمم الموردين من ERPNext. أعد المحاولة بعد دقائق."
      : "تعذر جلب الذمم الدائنة. تحقق من الاتصال وصلاحية تقرير الموردين.";
    return Response.json({ error: message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
