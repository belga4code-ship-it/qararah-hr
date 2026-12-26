import { qararahReportReader } from "@/lib/qararah-report-access";
import { branchConnections, validateSalesFilters } from "@/lib/erpnext-sales";
import { financialReport } from "@/lib/erp-financial";

export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  if (!await qararahReportReader()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const params = new URL(request.url).searchParams;
  const branch = params.get("branch") || "";
  const from = params.get("from") || "";
  const to = params.get("to") || "";
  try {
    validateSalesFilters({ branch, from, to, group: "Item", measure: "Value" });
    const config = (await branchConnections()).find(item => item.id === branch);
    if (!config?.company) throw new Error("ربط الفرع غير مهيأ.");
    const { result, summary } = await financialReport(branch, config.company, from, to);
    const rows = result.result.filter((row: unknown) => row && typeof row === "object" && !Array.isArray(row))
      .map((row: Record<string, unknown>) => ({
        account: String(row.account_name || row.account || ""),
        currency: typeof row.currency === "string" ? row.currency : "",
        indent: typeof row.indent === "number" ? row.indent : 0,
        total: row.total === null || row.total === undefined || row.total === "" || !Number.isFinite(Number(row.total)) ? null : Number(row.total),
      })).filter((row: { account: string; total: number | null }) => row.account || row.total !== null);
    return Response.json({ rows, summary, from, to, fetchedAt: new Date().toISOString() }, { headers });
  } catch (error) {
    console.error("Financial report failed:", error instanceof Error ? error.message : "unknown");
    return Response.json({ error: "تعذر قراءة تقرير الأرباح والخسائر من ERPNext. تحقق من الفترة وصلاحية التقرير." }, { status: 502, headers });
  }
}
