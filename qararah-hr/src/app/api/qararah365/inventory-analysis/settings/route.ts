import { qararahReportUser } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { tripoliDate } from "@/lib/qararah-exchange";

const headers = { "Cache-Control": "private, no-store" };

export async function PUT(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const value: unknown = await request.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value))
    return Response.json({ error: "الإعدادات غير صالحة." }, { status: 400, headers });
  const input = value as Record<string, unknown>;
  if (typeof input.branch !== "string" || typeof input.item !== "string" ||
      !/^[^\u0000-\u001f]{1,140}$/.test(input.item) ||
      !["unknown", "local", "imported"].includes(String(input.origin)) ||
      typeof input.dollarShare !== "number" || !Number.isFinite(input.dollarShare) ||
      input.dollarShare < 0 || input.dollarShare > 100 ||
      (input.purchaseMonth !== null && input.purchaseMonth !== undefined &&
        (typeof input.purchaseMonth !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(input.purchaseMonth) ||
          input.purchaseMonth > tripoliDate().slice(0, 7))))
    return Response.json({ error: "الإعدادات غير صالحة." }, { status: 400, headers });
  if (!(await salesConnections()).some(branch => branch.id === input.branch && branch.configured))
    return Response.json({ error: "الفرع غير مهيأ." }, { status: 400, headers });
  const { error } = await access.supabase.from("qararah365_inventory_item_settings")
    .upsert({ branch_id: input.branch, item_code: input.item, origin: input.origin,
      dollar_share: input.origin === "local" ? 0 : input.dollarShare,
      purchase_month: input.purchaseMonth || null,
      updated_at: new Date().toISOString(), updated_by: access.user.id },
      { onConflict: "branch_id,item_code" });
  return error ? Response.json({ error: "تعذر حفظ إعداد الصنف." }, { status: 503, headers }) :
    Response.json({ ok: true }, { headers });
}
