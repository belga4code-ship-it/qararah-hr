import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizeCommand, normalizePhone, sendWhatsAppReport, sendWhatsAppText, validMetaSignature } from "@/lib/whatsapp-reports";
import { canRunCommand, isHelpCommand, isNumericReportCommand, isReportAlias, resolveReportCommand } from "@/lib/whatsapp-report-policy";
import { branchChoice, branchDetailRequest, isBranchDetailMenu } from "@/lib/whatsapp-branch-dialogue-policy";
import { parseGroupInteraction } from "@/lib/whatsapp-group-interaction";
import { publicReportError, ReportFileDeliveryError } from "@/lib/whatsapp-report-errors";

export const maxDuration = 300;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && params.get("hub.mode") === "subscribe" && params.get("hub.verify_token") === token)
    return new Response(params.get("hub.challenge") || "", { status: 200 });
  return new Response("Forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const body = await request.text();
  if (!validMetaSignature(body, request.headers.get("x-hub-signature-256")))
    return new Response("Forbidden", { status: 403 });
  let payload: { entry?: { changes?: { value?: { messages?: { id?: string; from?: string; type?: string; text?: { body?: string } }[] } }[] }[] };
  try { payload = JSON.parse(body); } catch { return new Response("Bad request", { status: 400 }); }
  const db = createAdminClient();
  const { data: settings } = await db.from("whatsapp_report_settings").select("enabled,provider").eq("id", true).maybeSingle();
  if (!settings?.enabled || settings.provider !== "cloud") return Response.json({ ok: true });
  for (const entry of payload.entry || []) for (const change of entry.changes || []) for (const message of change.value?.messages || []) {
    if (message.type !== "text" || !message.id || !message.from || !message.text?.body) continue;
    const sender = normalizePhone(message.from);
    const phrase = normalizeCommand(message.text.body);
    const { data: commands } = await db.from("whatsapp_report_commands").select("phrase").eq("enabled", true);
    if (!branchChoice(phrase) && !branchDetailRequest(phrase) && !isBranchDetailMenu(phrase) && !["إلغاء", "الغاء"].includes(phrase) && !parseGroupInteraction(phrase) && !isHelpCommand(phrase) && !isNumericReportCommand(phrase) && !isReportAlias(phrase) &&
      !commands?.some(item => normalizeCommand(item.phrase) === phrase)) continue;
    const { data: logged, error: logError } = await db.from("whatsapp_report_logs").upsert({
      message_id: message.id, sender: sender || "invalid", command_text: phrase.slice(0, 500), status: "received",
    }, { onConflict: "message_id", ignoreDuplicates: true }).select("id,status").maybeSingle();
    if (logError || !logged || logged.status !== "received") continue;
    let sendingReport = false;
    let authorizedCommandPhrase = phrase;
    try {
      const result = await evaluateReportRequest(sender, phrase, { saveInteraction: true });
      let sendStatus = "not_sent";
      if (result.status === "success") {
        sendingReport = "document" in result;
        if ("retryCommand" in result && typeof result.retryCommand === "string") authorizedCommandPhrase = result.retryCommand;
        await sendWhatsAppReport(sender, result.text, "document" in result ? result.document : undefined);
        sendStatus = "sent";
      }
      await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: result.reportKey,
        branch_id: result.branch, source: result.source, status: result.status, send_status: sendStatus }).eq("id", logged.id);
    } catch (error) {
      let sendStatus = "failed";
      const [{ data: user }, { data: commands }] = await Promise.all([
        db.from("whatsapp_report_users").select("enabled,branch_id,allowed_commands").eq("phone", sender).maybeSingle(),
        db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled"),
      ]);
      const command = resolveReportCommand(user, authorizedCommandPhrase, commands || []);
      if (canRunCommand(user, command || null)) {
        try {
          await sendWhatsAppText(sender, sendingReport && !(error instanceof ReportFileDeliveryError) ?
            "تعذر إكمال إرسال ملفات التقرير. حاول لاحقًا أو تواصل مع الإدارة." :
            publicReportError(error));
          sendStatus = "sent";
        } catch { /* Keep the original error in the audit log. */ }
      }
      await db.from("whatsapp_report_logs").update({ status: "failed", send_status: sendStatus,
        error: error instanceof Error ? error.message.slice(0, 300) : "خطأ غير معروف" }).eq("id", logged.id);
    }
  }
  return Response.json({ ok: true });
}
