import { qararahReportReader } from "@/lib/qararah-report-access";
import { branchConnections } from "@/lib/erpnext-sales";
import { tripoliDate } from "@/lib/qararah-exchange";
import { monthRange } from "@/lib/rep-performance";
import { repReport } from "@/lib/erp-reps";

export const maxDuration = 240;
export async function GET(request: Request) {
  if (!(await qararahReportReader())) return new Response(null, { status: 403 });
  const q = new URL(request.url).searchParams;
  const month = q.get("month") || "",
    today = tripoliDate();
  try {
    monthRange(month, today);
  } catch {
    return new Response(null, { status: 400 });
  }
  const config = (await branchConnections()).find((b) => b.id === q.get("branch"));
  if (!config?.company || !config.key || !config.secret || !config.url) return new Response(null, { status: 400 });
  try {
    const data = await repReport(
      config,
      month,
      today,
      AbortSignal.any([request.signal, AbortSignal.timeout(220000)]),
    );
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const mismatch = error instanceof Error && error.message === "team mismatch";
    return Response.json(
      {
        error: mismatch
          ? "اختلفت عينة الفاتورة عن بيانات الفريق. أوقفنا احتساب الفرع."
          : "تعذر التحقق من فواتير الفرع. راجع الاتصال وصلاحيات القراءة.",
      },
      { status: 502 },
    );
  }
}
