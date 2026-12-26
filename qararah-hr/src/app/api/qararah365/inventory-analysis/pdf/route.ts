import { qararahReportReader } from "@/lib/qararah-report-access";
import { renderInventoryAnalysisPdf } from "@/lib/inventory-analysis-pdf";
import type { InventoryAnalysis } from "@/lib/inventory-analysis";

export const maxDuration = 180;
export async function GET(request: Request) {
  const access = await qararahReportReader();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return Response.json({ error: "معرّف التقرير غير صالح." }, { status: 400 });
  const { data, error } = await access.supabase.from("qararah365_inventory_reports")
    .select("report,approved_at").eq("id", id).maybeSingle();
  if (error || !data) return Response.json({ error: "التقرير غير موجود." }, { status: 404 });
  const report = data.report as InventoryAnalysis;
  if (!Array.isArray(report.items) || report.items.length > 3000)
    return Response.json({ error: "التقرير كبير جداً لتصدير PDF." }, { status: 413 });
  try {
    const pdf = await renderInventoryAnalysisPdf(report, data.approved_at);
    return new Response(new Uint8Array(pdf), { headers: { "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="Qararah-Inventory-Analysis-${report.options.to}.pdf"`,
      "Content-Length": String(pdf.length), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return Response.json({ error: "تعذر إنشاء ملف PDF." }, { status: 500 });
  }
}
