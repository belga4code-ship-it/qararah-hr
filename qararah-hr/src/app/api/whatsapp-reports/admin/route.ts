import { qararahReportUser } from "@/lib/qararah-report-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizePhone, sendWhatsAppReport } from "@/lib/whatsapp-reports";
import { reportTypes } from "@/lib/whatsapp-report-policy";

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
  const [settings, users, commands, logs, favorites] = await Promise.all([
    db.from("whatsapp_report_settings").select("enabled,phone_number,provider,updated_at").eq("id", true).maybeSingle(),
    db.from("whatsapp_report_users").select("id,phone,name,employee_id,branch_id,enabled,allowed_commands,greet_summary,owner_mode").order("created_at", { ascending: false }),
    db.from("whatsapp_report_commands").select("id,phrase,report_key,branch_id,enabled,format").order("phrase"),
    db.from("whatsapp_report_logs").select("sender,user_name,command_text,report_key,branch_id,source,status,send_status,error,requested_at,file_delivery")
      .order("requested_at", { ascending: false }).limit(50),
    db.from("whatsapp_favorites").select("phone,slot,label").order("slot"),
  ]);
  const error = settings.error || users.error || commands.error || logs.error || favorites.error;
  if (error) return Response.json({ error: "جداول الخدمة غير متاحة. طبّق ترحيل قاعدة البيانات أولًا." }, { status: 503 });
  return Response.json({ settings: settings.data, users: users.data, commands: commands.data, logs: logs.data,
    favorites: favorites.data,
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
  if (input.action === "branch_invoice_test") {
    if (request.headers.get("x-branch-invoice-test") !== "1" || typeof input.branch !== "string")
      return Response.json({ error: "طلب غير صالح." }, { status: 400 });
    try {
      const { sendInvoiceTest } = await import("@/lib/branch-invoice-test");
      const error = await sendInvoiceTest(input);
      return error ? Response.json({ error }, { status: 409 }) : Response.json({ sent: true });
    } catch {
      return Response.json({ error: "تعذر تأكيد الإرسال. راجع السجل وواتساب قبل إعادة المحاولة." }, { status: 502 });
    }
  }
  if (input.action === "invoice_reminders_preview") {
    if (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" && process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true")
      return Response.json({error:"قراءة ERPNext غير مفعلة."}, {status:403});
    try {
      const { previewInvoices } = await import("@/lib/preview-invoice-reminders");
      const result = await previewInvoices(input.branch, input.exactMilestones === true);
      if (!result) return Response.json({error:"اختر فرعًا من القائمة."},{status:400});
      const { invoiceImage } = await import("@/lib/invoice-summary-image");
      const index = Number.isInteger(input.index) && input.index >= 0 && input.index < result.summaries.length ? input.index : 0;
      const image = result.summaries[index] ? (await invoiceImage(result.summaries[index])).toString("base64") : null;
      const { invoiceRecipient } = await import("@/lib/branch-invoice-test");
      const recipient = image ? await invoiceRecipient(input.branch).catch(() => null) : null;
      return Response.json({ ...result, image, index, recipient },{headers:{"Cache-Control":"private, no-store"}});
    } catch {
      return Response.json({error:"تعذرت قراءة الفواتير. راجع اتصال الفرع وصلاحيات القراءة."},{status:502});
    }
  }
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
  if (input.action === "owner_mode") {
    const phone = typeof input.phone === "string" ? normalizePhone(input.phone) : "";
    if (!phone || input.phone !== phone || input.confirm_phone !== phone || typeof input.enabled !== "boolean")
      return Response.json({ error: "أعد كتابة رقم الهاتف كاملًا لتأكيد تغيير وضع المالك." }, { status: 400 });
    const { data, error } = await db.rpc("set_whatsapp_report_owner", {
      p_phone: phone, p_enabled: input.enabled,
    });
    if (error?.code === "23505")
      return Response.json({ error: "يوجد مالك بالفعل. ألغِ وضع المالك الحالي أولًا." }, { status: 409 });
    if (error) return Response.json({ error: "تعذر تغيير وضع المالك." }, { status: 500 });
    if (data !== true)
      return Response.json({ error: "تحقق من حالة الرقم. يلزم مستخدم إدارة عامة مسجّل ومفعّل." }, { status: 409 });
    return Response.json({ ok: true });
  }
  if (input.action === "user") {
    const phone = normalizePhone(String(input.phone || ""));
    const name = String(input.name || "").trim();
    const branch = String(input.branch_id || "");
    if (!phone || !name || name.length > 100 || !["holding","gr","enbaak","tameer","sabaa","ain_zara","wadi_al_rabee"].includes(branch))
      return Response.json({ error: "بيانات المستخدم غير صالحة. أدخل الرقم بصيغة دولية." }, { status: 400 });
    const requested = Array.isArray(input.report_keys) ? input.report_keys.filter((key: unknown) =>
      typeof key === "string" && reportTypes.some(report => report.key === key)) :
      reportTypes.filter(report => report.key !== "attendance_today").map(report => report.key);
    const { data: available, error: commandError } = await db.from("whatsapp_report_commands")
      .select("phrase,report_key,branch_id").eq("enabled", true);
    if (commandError) return Response.json({ error: commandError.message }, { status: 500 });
    const allowed = (available || []).filter(command => (branch === "holding" || command.branch_id === branch) &&
      requested.includes(command.report_key)).map(command => command.phrase);
    const values = { name, branch_id: branch, employee_id: input.employee_id || null,
      enabled: input.enabled !== false, allowed_commands: allowed, greet_summary: false };
    // Guard the write itself. A concurrent promotion or insert must never fall back to an overwrite.
    const updated = await db.from("whatsapp_report_users").update(values)
      .eq("phone", phone).eq("owner_mode", false).select("id").maybeSingle();
    const { error } = updated.error || updated.data ? updated :
      await db.from("whatsapp_report_users").insert({ phone, ...values });
    if (error?.code === "23505")
      return Response.json({ error: "الرقم مسجّل بالفعل. لا يمكن استبدال بيانات المالك. حدّث القائمة." }, { status: 409 });
    return Response.json(error ? { error: "تعذر حفظ المستخدم." } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "greet_summary") {
    const phone = normalizePhone(String(input.phone || ""));
    if (!phone || typeof input.enabled !== "boolean")
      return Response.json({ error: "بيانات التحية غير صالحة." }, { status: 400 });
    const update = db.from("whatsapp_report_users").update({ greet_summary: input.enabled })
      .eq("phone", phone).eq("branch_id", "holding").eq("owner_mode", false);
    if (input.enabled) {
      const { data, error } = await db.from("whatsapp_report_commands").select("phrase")
        .eq("report_key", "sales_center").eq("enabled", true);
      if (error) return Response.json({ error: "تعذر التحقق من صلاحيات المبيعات." }, { status: 500 });
      if (!data?.length) return Response.json({ error: "مركز المبيعات غير متاح." }, { status: 403 });
      update.eq("enabled", true).overlaps("allowed_commands", data.map(c => c.phrase));
    }
    const { data, error } = await update.select("id").maybeSingle();
    if (error) return Response.json({ error: "تعذر حفظ إعداد التحية." }, { status: 500 });
    if (!data) return Response.json({ error: "يلزم رقم إدارة عامة مفعّل وله صلاحية مركز المبيعات." }, { status: 403 });
    return Response.json({ ok: true });
  }
  if (input.action === "remove_favorite") {
    const phone = normalizePhone(String(input.phone || ""));
    const slot = input.slot;
    if (!phone || !Number.isInteger(slot) || slot < 1 || slot > 8)
      return Response.json({ error: "رقم الهاتف أو خانة المفضلة غير صالحة." }, { status: 400 });
    const { error } = await db.from("whatsapp_favorites").delete().eq("phone", phone).eq("slot", slot);
    return Response.json(error ? { error: "تعذرت إزالة المفضلة." } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "user_status") {
    const phone = normalizePhone(String(input.phone || ""));
    if (!phone || typeof input.enabled !== "boolean")
      return Response.json({ error: "بيانات المستخدم غير صالحة." }, { status: 400 });
    const { data: user, error } = await db.from("whatsapp_report_users")
      .update({ enabled: input.enabled }).eq("phone", phone).eq("owner_mode", false).select("id").maybeSingle();
    if (error) return Response.json({ error: error.message }, { status: 500 });
    if (!user) return Response.json({ error: "المستخدم غير موجود." }, { status: 404 });
    return Response.json({ ok: true });
  }
  if (input.action === "permissions") {
    const phone = normalizePhone(String(input.phone || ""));
    const key = String(input.report_key || "");
    const center = key === "sales_center" || key === "reps_center";
    if (!phone || (!center && !reportTypes.some(report => report.key === key)) || typeof input.enabled !== "boolean")
      return Response.json({ error: "بيانات الصلاحية غير صالحة." }, { status: 400 });
    const { data: user, error: userError } = await db.from("whatsapp_report_users")
      .select("branch_id,allowed_commands").eq("phone", phone).eq("owner_mode", false).single();
    if (userError || !user) return Response.json({ error: "المستخدم غير موجود." }, { status: 404 });
    if (key === "attendance_today" && user.branch_id !== "holding")
      return Response.json({ error: "تقرير الحضور العام متاح للإدارة العامة فقط." }, { status: 403 });
    const { data: commands, error: commandError } = await db.from("whatsapp_report_commands")
      .select("phrase,branch_id").eq("report_key", key).eq("enabled", true);
    if (commandError) return Response.json({ error: commandError.message }, { status: 500 });
    const phrases = (commands || []).filter(command => (!center || command.branch_id === input.branch_id) &&
      (user.branch_id === "holding" || command.branch_id === user.branch_id))
      .map(command => command.phrase);
    if (center && !phrases.length) return Response.json({ error: "الفرع غير متاح لهذا الرقم." }, { status: 403 });
    const allowed = new Set<string>(user.allowed_commands || []);
    for (const phrase of phrases) if (input.enabled) allowed.add(phrase); else allowed.delete(phrase);
    const clearGreeting = key === "sales_center" && !input.enabled &&
      !commands?.some(command => allowed.has(command.phrase));
    const { data: saved, error } = await db.from("whatsapp_report_users").update({
      allowed_commands: [...allowed], ...(clearGreeting ? { greet_summary: false } : {}),
    }).eq("phone", phone).eq("owner_mode", false).eq("branch_id", user.branch_id).select("id").maybeSingle();
    if (!error && !saved) return Response.json({ error: "تغيّرت حالة المستخدم. حدّث القائمة." }, { status: 409 });
    return Response.json(error ? { error: error.message } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "command") {
    const phrase = String(input.phrase || "").normalize("NFKC").trim();
    const branch = String(input.branch_id || "");
    const reportKey = String(input.report_key || "branch_manager");
    if (/^(مركز المبيعات|أداء المندوبين) /.test(phrase) || !phrase || phrase.length > 100 || !reportTypes.some(report => report.key === reportKey) ||
      (["branch_comparison", "attendance_today"].includes(reportKey) && branch !== "holding") ||
      !["holding","gr","enbaak","tameer","sabaa","ain_zara","wadi_al_rabee"].includes(branch))
      return Response.json({ error: "الأمر أو الفرع غير صالح." }, { status: 400 });
    const { error } = await db.from("whatsapp_report_commands").upsert({ phrase, branch_id: branch,
      report_key: reportKey, enabled: input.enabled !== false, format: "text" }, { onConflict: "phrase" });
    return Response.json(error ? { error: error.message } : { ok: true }, { status: error ? 500 : 200 });
  }
  if (input.action === "download_file") {
    const sender = normalizePhone(String(input.phone || ""));
    const format = String(input.format || "");
    if (!sender || !["pdf", "excel"].includes(format))
      return Response.json({ error: "طلب الملف غير صالح." }, { status: 400 });
    try {
      const result = await evaluateReportRequest(sender, String(input.phrase || ""));
      if (result.status !== "success" || !("document" in result) || !result.document)
        return Response.json({ error: "التقرير غير متاح لهذا الرقم أو الأمر." }, { status: 403 });
      const { createReportFiles } = await import("@/lib/whatsapp-report-files");
      const files = await createReportFiles(result.document);
      const file = format === "pdf" ? files.pdf : files.excel;
      return new Response(new Uint8Array(file.bytes), { headers: {
        "Content-Type": file.mimeType, "Content-Disposition": `attachment; filename="${file.fileName}"`,
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      } });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : "تعذر إنشاء الملف." }, { status: 502 });
    }
  }
  if (input.action === "preview" || input.action === "send_test") {
    const sender = normalizePhone(String(input.phone || ""));
    if (!sender) return Response.json({ error: "رقم غير صالح." }, { status: 400 });
    const phrase = String(input.phrase || "");
    let evaluated: { userName: string | null; reportKey: string | null; branch: string | null; source: string | null } | null = null;
    try {
      const result = evaluated = phrase.trim() === "تجربة مديونية الفروع"
        ? await (await import("@/lib/whatsapp-daily-debt")).previewDailyDebt(sender)
        : await evaluateReportRequest(sender, phrase, { saveInteraction: input.action === "send_test" });
      if (result?.status !== "success") return Response.json({ error: !result || result.status === "denied" ? "الرقم أو الأمر غير مصرح له." : "الأمر غير معروف." }, { status: 403 });
      if (input.action === "send_test") {
        const { data: settings } = await db.from("whatsapp_report_settings").select("provider,enabled").eq("id", true).single();
        if (!settings?.enabled) return Response.json({ error: "البوت متوقف؛ شغّله قبل إرسال رسالة اختبار." }, { status: 409 });
        if (settings?.provider === "qr") {
          const { sendQrReport } = await import("@/lib/whatsapp-qr-runtime");
          await sendQrReport(sender, result.text, "document" in result ? result.document : undefined);
        } else await sendWhatsAppReport(sender, result.text,
          "document" in result ? result.document : undefined);
        await db.from("whatsapp_report_logs").insert({ sender, user_name: result.userName,
          command_text: phrase.slice(0, 500), report_key: result.reportKey,
          branch_id: result.branch, source: result.source, status: "success", send_status: "sent" });
      }
      return Response.json({ text: result.text, source: result.source,
        audit: "document" in result ? result.document?.audit || null : null,
        hasDocument: "document" in result && Boolean(result.document),
        formats: "document" in result && result.document ? result.document.formats || ["excel", "pdf"] : [],
        sent: input.action === "send_test" });
    } catch (error) {
      if (input.action === "send_test") await db.from("whatsapp_report_logs").insert({ sender,
        user_name: evaluated?.userName, command_text: phrase.slice(0, 500),
        report_key: evaluated?.reportKey, branch_id: evaluated?.branch, source: evaluated?.source,
        status: "failed", send_status: "failed", error: error instanceof Error ? error.message.slice(0, 300) : "خطأ غير معروف" });
      return Response.json({ error: error instanceof Error ? error.message : "تعذر إنشاء التقرير." }, { status: 502 });
    }
  }
  return Response.json({ error: "إجراء غير معروف." }, { status: 400 });
}
