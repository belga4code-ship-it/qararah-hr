import { qararahReportUser } from "@/lib/qararah-report-access";
import { tripoliDate } from "@/lib/qararah-exchange";

const headers = { "Cache-Control": "private, no-store" };
const validMonth = (value: unknown): value is string => typeof value === "string" &&
  /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);

export async function GET() {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const { data, error } = await access.supabase.from("qararah365_inventory_fx_rates")
    .select("month,lyd_per_usd,updated_at").order("month", { ascending: false }).limit(120);
  return error ? Response.json({ error: "تعذر قراءة أسعار الدولار الشهرية؛ تحقق من تحديث قاعدة البيانات." },
    { status: 503, headers }) : Response.json({ rates: data }, { headers });
}

export async function PUT(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const value: unknown = await request.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value))
    return Response.json({ error: "بيانات السعر غير صالحة." }, { status: 400, headers });
  const { month, rate } = value as Record<string, unknown>;
  if (!validMonth(month) || month > tripoliDate().slice(0, 7) ||
      typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || rate > 1000)
    return Response.json({ error: "أدخل السنة والشهر وسعر الدولار بالدينار بشكل صحيح." },
      { status: 400, headers });
  const { error } = await access.supabase.from("qararah365_inventory_fx_rates")
    .upsert({ month, lyd_per_usd: rate, updated_at: new Date().toISOString(),
      updated_by: access.user.id }, { onConflict: "month" });
  return error ? Response.json({ error: "تعذر حفظ سعر الدولار الشهري." }, { status: 503, headers }) :
    Response.json({ ok: true, month, rate }, { headers });
}
