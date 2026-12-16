import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchDebts } from "@/lib/erpnext-debts";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  try {
    const report = await fetchDebts(query.get("branch") || "holding", query.get("date") || "");
    return Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "تعذر جلب الذمم. تحقق من الاتصال وصلاحيات التقرير." }, { status: 502 });
  }
}
