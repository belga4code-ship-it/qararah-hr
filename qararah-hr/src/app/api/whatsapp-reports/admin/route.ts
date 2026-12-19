import { qararahReportUser } from "@/lib/qararah-report-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizePhone, sendWhatsAppText } from "@/lib/whatsapp-reports";

async function authorized() { return Boolean(await qararahReportUser()); }

async function verifiedMetaPhone(expected: string | null) {
  const token = process.env.WHATSAPP_CLOUD_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id || !expected) throw new Error("رقم البوت أو مفاتيح Meta غير مكتملة.");
  const response = await fetch(`https://graph.facebook.com/v23.0/${encodeURIComponent(id)}?fields=display_phone_number,verified_name`, {
    headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`فشل فحص Meta (HTTP ${response.status}).`);
  const body = await response.json();
  if (normalizePhone(String(body.display_phone_number || "")) !== normalizePhone(expected))
    throw new Error("رقم Meta لا يطابق رقم البوت المحدد. لم يُفعّل الاتصال.");
  return String(body.display_phone_number);
}

export async function GET() {
  if (!await authorized()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const db = createAdminClient();
  const [settings, users, commands, logs] = await Promise.all([
    db.from("whatsapp_report_settings").select("enabled,phone_number,provider,updated_at").eq("id", true).maybeSingle(),
    db.from("whatsapp_report_users").select("id,phone,name,employee_id,branch_id,enabled,allowed_commands").order("created_at", { ascending: false }),
    db.from("whatsapp_report_commands").select("id,phrase,report_key,branch_id,enabled,format").order("phrase"),
    db.from("whatsapp_report_logs").select("sender,user_name,command_text,report_key,branch_id,source,status,send_status,error,requested_at")
      .order("requested_at", { ascending: false }).limit(50),
  ]);
  const error = settings.error || users.error || commands.error || logs.error;
  if (error) return Response.json({ error: "جداول الخدمة غير متاحة. طبّق ترحيل قاعدة البيانات أولًا." }, { status: 503 });
  return Response.json({ settings: settings.data, users: users.data, commands: commands.data, logs: logs.data,
    configured: Boolean(process.env.WHATSAPP_CLOUD_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID &&
      process.env.WHATSAPP_META_APP_SECRET && process.env.WHATSAPP_VERIFY_TOKEN),
    qrAllowed: process.env.WHATSAPP_QR_ALLOWED === "true" && Boolean(process.env.WHATSAPP_SESSION_KEY),
    erpAccessMode: process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" ? "read_only" :
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT === "true" ? "elevated_pilot" : "blocked" });
}

export async function POST(request: Request) {
  if (!await authorized()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const input = await request.json().catch(() => null);
  if (!input || typeof input !== "object") return Response.json({ error: "طلب غير صالح." }, { status: 400 });
  const db = createAdminClient();
  if (input.action === "connection_test") {
    try {
      const { data: settings } = await db.from("whatsapp_report_settings").select("phone_number").eq("id", true).single();
      const phone = await verifiedMetaPhone(settings?.phone_number || null);
      return Response.json({ ok: true, phone });
    } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "تعذر الاتصال بـMeta." }, { status: 502 }); }
  }
  if (input.action === "settings") {
    if (typeof input.enabled !== "boolean" || (input.enabled &&
      process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" &&
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true"))
      return Response.json({ error: "يلزم تأكيد مفتاح ERP للقراءة فقط أو تفعيل خيار تجربة المفتاح الحالي صراحةً." }, { status: 400 });
    if (input.enabled) {
      try {
        const { data: settings } = await db.from("whatsapp_report_settings").select("phone_number,provider").eq("id", true).single();
        if (settings?.provider === "qr") {
          const { qrStatus } = await import("@/lib/whatsapp-qr-runtime");
          if (qrStatus().status !== "connected") throw new Error("امسح QR وانتظر اتصال واتساب أولًا.");
        } else {
          if (!(process.env.WHATSAPP_META_APP_SECRET && process.env.WHATSAPP_VERIFY_TOKEN)) throw new Error("مفاتيح Meta غير مكتملة.");
          await verifiedMetaPhone(settings?.phone_number || null);
        }
      } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "تعذر فحص اتصال واتساب." }, { status: 400 }); }
    }
    const { error } = await db.from("whatsapp_report_settings").update({ enabled: input.enabled, updated_at: new Date().toISOString() }).eq("id", true);
    return Response.json(error ? { error: error.message } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "user") {
    const phone = normalizePhone(String(input.phone || ""));
    const name = String(input.name || "").trim();
    const branch = String(input.branch_id || "");
    if (!phone || !name || name.length > 100 || !["holding","gr","enbaak","tameer","sabaa","ain_zara","wadi_al_rabee"].includes(branch))
      return Response.json({ error: "بيانات المستخدم غير صالحة. أدخل الرقم بصيغة دولية." }, { status: 400 });
    const { error } = await db.from("whatsapp_report_users").upsert({ phone, name, branch_id: branch,
      employee_id: input.employee_id || null, enabled: input.enabled !== false,
      allowed_commands: Array.isArray(input.allowed_commands) ? input.allowed_commands :
        branch === "sabaa" || branch === "holding" ? ["تقرير مدير فرع السبعة", "تقرير السبعة"] : [] }, { onConflict: "phone" });
    return Response.json(error ? { error: error.message } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "command") {
    const phrase = String(input.phrase || "").normalize("NFKC").trim();
    const branch = String(input.branch_id || "");
    if (!phrase || phrase.length > 100 || !["holding","gr","enbaak","tameer","sabaa","ain_zara","wadi_al_rabee"].includes(branch))
      return Response.json({ error: "الأمر أو الفرع غير صالح." }, { status: 400 });
    const { error } = await db.from("whatsapp_report_commands").upsert({ phrase, branch_id: branch,
      report_key: "branch_manager", enabled: input.enabled !== false, format: "text" }, { onConflict: "phrase" });
    return Response.json(error ? { error: error.message } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "preview" || input.action === "send_test") {
    const sender = normalizePhone(String(input.phone || ""));
    if (!sender) return Response.json({ error: "رقم غير صالح." }, { status: 400 });
    let evaluated: Awaited<ReturnType<typeof evaluateReportRequest>> | null = null;
    try {
      const result = evaluated = await evaluateReportRequest(sender, String(input.phrase || ""));
      if (result.status !== "success") return Response.json({ error: result.status === "denied" ? "الرقم أو الأمر غير مصرح له." : "الأمر غير معروف." }, { status: 403 });
      if (input.action === "send_test") {
        const { data: settings } = await db.from("whatsapp_report_settings").select("provider").eq("id", true).single();
        if (settings?.provider === "qr") {
          const { sendQrText } = await import("@/lib/whatsapp-qr-runtime");
          await sendQrText(sender, result.text);
        } else await sendWhatsAppText(sender, result.text);
        await db.from("whatsapp_report_logs").insert({ sender, user_name: result.userName,
          command_text: String(input.phrase || "").slice(0, 500), report_key: result.reportKey,
          branch_id: result.branch, source: result.source, status: "success", send_status: "sent" });
      }
      return Response.json({ text: result.text, source: result.source, sent: input.action === "send_test" });
    } catch (error) {
      if (input.action === "send_test") await db.from("whatsapp_report_logs").insert({ sender,
        user_name: evaluated?.userName, command_text: String(input.phrase || "").slice(0, 500),
        report_key: evaluated?.reportKey, branch_id: evaluated?.branch, source: evaluated?.source,
        status: "failed", send_status: "failed", error: error instanceof Error ? error.message.slice(0, 300) : "خطأ غير معروف" });
      return Response.json({ error: error instanceof Error ? error.message : "تعذر إنشاء التقرير." }, { status: 502 });
    }
  }
  return Response.json({ error: "إجراء غير معروف." }, { status: 400 });
}
