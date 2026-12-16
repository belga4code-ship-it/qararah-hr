import { canViewQararahReports } from "@/lib/qararah-report-access";
import { fetchStock } from "@/lib/erpnext-stock";
import { fetchSalesReport } from "@/lib/erpnext-sales";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  try {
    const branch = query.get("branch") || "holding";
    const to = query.get("to") || "";
    const result = query.get("mode") === "velocity"
      ? await fetchSalesReport({ branch, from: query.get("from") || "", to, group: "Item", measure: "Quantity" })
      : await fetchStock(branch, query.get("report") || "Stock Balance", query.get("from") || "", to,
        query.get("warehouse") || "", query.get("item") || "");
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "تعذر جلب المخزون. تحقق من اتصال ERPNext وصلاحيات التقرير." }, { status: 502 });
  }
}
