import { qararahReportReader } from "@/lib/qararah-report-access";
import { financeUser } from "@/lib/qararah-finance-access";
import { tripoliDate } from "@/lib/qararah-exchange";

export async function GET() {
  const access = await qararahReportReader();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const today = tripoliDate();
  const { data, error } = await access.supabase.from("qararah365_exchange_rates")
    .select("id,rate_date,usd_lyd,source,notes,created_by,created_at")
    .lte("rate_date", today).order("rate_date", { ascending: false })
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(60);
  if (error) return Response.json({ error: "تعذر قراءة الأسعار. تحقق من ترحيل قاعدة البيانات." }, { status: 503 });
  return Response.json({ today, rows: data }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  const access = await financeUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403 });
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "بيانات غير صالحة." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "بيانات غير صالحة." }, { status: 400 });
  }
  const rate = Number(body.rate);
  if (!Number.isFinite(rate) || rate <= 0 || rate >= 1000 || typeof body.source !== "string" ||
      body.source.trim().length < 2 || body.source.trim().length > 240 ||
      (body.notes != null && (typeof body.notes !== "string" || body.notes.length > 1000))) {
    return Response.json({ error: "أدخل سعراً موجباً ومصدره." }, { status: 400 });
  }
  const { error } = await access.supabase.from("qararah365_exchange_rates").insert({
    rate_date: tripoliDate(), usd_lyd: rate, source: body.source.trim(),
    notes: body.notes?.trim() || null, created_by: access.user.id,
  });
  if (error) return Response.json({ error: "تعذر الحفظ. تحقق من الصلاحيات وترحيل قاعدة البيانات." }, { status: 503 });
  return Response.json({ ok: true }, { status: 201 });
}
