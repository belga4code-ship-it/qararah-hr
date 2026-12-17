import { canViewQararahReports } from "@/lib/qararah-report-access";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const query = new URL(request.url).searchParams;
  const supabase = await createClient();
  const { data, error } = await supabase.from("qararah365_followups").select("*")
    .eq("erp_branch", query.get("branch") || "").eq("customer_code", query.get("customer") || "")
    .order("created_at", { ascending: false }).limit(100);
  if (error) return Response.json({ error: "تعذر قراءة سجل المتابعة. تحقق من تطبيق ترحيل قاعدة البيانات." }, { status: 503 });
  return Response.json({ rows: data }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  let body;
  try { body = await request.json(); } catch { return Response.json({ error: "بيانات غير صالحة." }, { status: 400 }); }
  if (!["holding", "gr", "enbaak", "tameer"].includes(body.branch) || typeof body.customer !== "string" ||
      !body.customer.trim() || body.customer.length > 240 || typeof body.notes !== "string" ||
      body.notes.trim().length < 2 || body.notes.length > 2000 ||
      !["contacted", "no_answer", "promise", "disputed", "other"].includes(body.outcome) ||
      (body.amount != null && (!Number.isFinite(Number(body.amount)) || Number(body.amount) < 0)) ||
      (body.nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(body.nextDate))) {
    return Response.json({ error: "راجع بيانات المتابعة." }, { status: 400 });
  }
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const { error } = await supabase.from("qararah365_followups").insert({
    erp_branch: body.branch, customer_code: body.customer, notes: body.notes.trim(), outcome: body.outcome,
    promised_amount: body.amount == null ? null : Number(body.amount), next_date: body.nextDate || null,
    assignee: typeof body.assignee === "string" ? body.assignee.slice(0, 240) : null, created_by: user.id,
  });
  if (error) return Response.json({ error: "تعذر حفظ المتابعة. تحقق من ترحيل قاعدة البيانات." }, { status: 503 });
  return Response.json({ ok: true }, { status: 201 });
}
