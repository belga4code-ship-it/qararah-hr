import { qararahReportUser } from "@/lib/qararah-report-access";

export async function DELETE(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403 });
  if (request.headers.get("X-Qararah-Action") !== "clear-cache")
    return Response.json({ error: "طلب غير صالح." }, { status: 400 });
  const { error } = await access.supabase.from("qararah365_report_cache").delete().neq("cache_key", "");
  if (error) return Response.json({ error: "تعذر مسح النسخ المحفوظة." }, { status: 503 });
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
