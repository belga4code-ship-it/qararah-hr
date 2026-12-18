import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchProfitReport } from "@/lib/qararah-profit-report";
import { cachedQararahReport, reportCacheKey, reportFailureMessage } from "@/lib/qararah-report-cache";
import { profitFromDrive } from "@/lib/qararah-drive-fallback";

export const maxDuration = 120;

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const filters = { branch: query.get("branch") || "holding", from: query.get("from") || "",
    to: query.get("to") || "", group: query.get("group") || "Item Code" };
  try {
    const report = await cachedQararahReport(reportCacheKey("profit", filters), query.get("refresh") === "1",
      () => fetchProfitReport(filters.branch, filters.from, filters.to, filters.group),
      () => profitFromDrive(filters.branch, filters.from, filters.to, filters.group), query.get("source") === "drive");
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const cause = error instanceof Error ? error : null;
    const code = cause && "cause" in cause && typeof cause.cause === "object" && cause.cause !== null && "code" in cause.cause
      ? String(cause.cause.code) : "";
    const message = cause?.name === "TimeoutError" || code === "UND_ERR_CONNECT_TIMEOUT"
      ? "تقرير الربح الإجمالي تأخر من ERPNext. جرّب فترة أقصر ثم أعد الجلب."
      : /HTTP (401|403)/.test(cause?.message || "")
        ? "حساب الربط لا يملك صلاحية قراءة تقرير الربح الإجمالي."
        : /HTTP (502|503|504)/.test(cause?.message || "")
          ? "سيرفر ERPNext مشغول حالياً. أعد المحاولة بعد دقائق."
          : cause?.message === "استجابة التقرير غير صالحة."
            ? "رجعت استجابة غير مكتملة من تقرير الربح الإجمالي. أعد المحاولة."
            : "تعذر جلب تقرير الربح الإجمالي. تحقق من اتصال ERPNext أو اختر فترة أقصر.";
    return Response.json({ error: reportFailureMessage(error, message) }, { status: 502 });
  }
}
