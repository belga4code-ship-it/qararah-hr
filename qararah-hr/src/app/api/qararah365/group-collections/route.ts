import { canViewQararahReports } from "@/lib/qararah-report-access";
import { cachedQararahReport, reportCacheKey } from "@/lib/qararah-report-cache";
import { fetchCustomerGroupCollections } from "@/lib/erpnext-group-collections";

export const maxDuration = 300;

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const branch = query.get("branch") || "enbaak";
  const year = Number(query.get("year"));
  if (!/^20\d{2}$/.test(query.get("year") || "") || !Number.isInteger(year))
    return Response.json({ error: "اختر السنة المطلوبة." }, { status: 400 });
  try {
    const report = await cachedQararahReport(reportCacheKey("customer-group-collections-v1", {
      branch, year: String(year),
    }), query.get("refresh") === "1", () => fetchCustomerGroupCollections(branch, year));
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "تعذر استخراج تحصيل مجموعات العملاء." },
      { status: 502, headers: { "Cache-Control": "private, no-store" } });
  }
}
