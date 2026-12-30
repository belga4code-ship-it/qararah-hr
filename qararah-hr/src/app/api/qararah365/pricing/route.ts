import { qararahReportReader } from "@/lib/qararah-report-access";
import { tripoliDate } from "@/lib/qararah-exchange";
import { fetchPricingInputs } from "@/lib/qararah-pricing";

export const maxDuration = 120;

export async function GET(request: Request) {
  const access = await qararahReportReader();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const branch = new URL(request.url).searchParams.get("branch") || "holding";
  if (!["holding", "gr", "enbaak", "tameer", "misrata_cut", "misrata_cut_new"].includes(branch)) return Response.json({ error: "فرع غير صالح." }, { status: 400 });
  const today = tripoliDate();
  const { data: rate, error } = await access.supabase.from("qararah365_exchange_rates")
    .select("usd_lyd,rate_date,source,created_at").eq("rate_date", today)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (error) return Response.json({ error: "تعذر قراءة سعر الصرف." }, { status: 503 });
  if (!rate) return Response.json({ error: "سجل سعر صرف اليوم أولاً." }, { status: 409 });
  try {
    const inputs = await fetchPricingInputs(branch, today);
    return Response.json({ ...inputs, rate }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ error: "تعذر قراءة المخزون أو فواتير القابضة من ERPNext. تحقق من الاتصال والصلاحيات." }, { status: 502 });
  }
}
