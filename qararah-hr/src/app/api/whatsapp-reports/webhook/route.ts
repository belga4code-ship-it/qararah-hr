import { beginWhatsAppOperation, isEnabledWhatsAppSender } from "@/lib/whatsapp-busy";
import { isCenterInput } from "@/lib/whatsapp-center-input";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizeCommand, normalizePhone, sendWhatsAppReport, sendWhatsAppText, validMetaSignature } from "@/lib/whatsapp-reports";
import { canRunCommand, isHelpCommand, isNumericReportCommand, isReportAlias, isRetryPdfCommand, resolveReportCommand } from "@/lib/whatsapp-report-policy";
import { claimPdfRetry, finishPdfRetry, savePdfRetry } from "@/lib/whatsapp-pdf-retry";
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
  const messages = payload.entry?.flatMap(entry =>
    entry.changes?.flatMap(change => change.value?.messages || []) || []) || [];
  await Promise.all(messages.map(async message => {
    if (message.type !== "text" || !message.id || !message.from || !message.text?.body) return;
    const sender = normalizePhone(message.from);
    if (!sender) return;
    const phrase = normalizeCommand(message.text.body);
    const { data: commands } = await db.from("whatsapp_report_commands").select("phrase").eq("enabled", true);
    if (!isCenterInput(phrase) && !branchChoice(phrase) && !branchDetailRequest(phrase) && !isBranchDetailMenu(phrase) && !["إلغاء", "الغاء"].includes(phrase) && !parseGroupInteraction(phrase) && !isHelpCommand(phrase) && !isRetryPdfCommand(phrase) && !isNumericReportCommand(phrase) && !isReportAlias(phrase) &&
      !commands?.some(item => normalizeCommand(item.phrase) === phrase)) return;
    const { data: logged, error: logError } = await db.from("whatsapp_report_logs").upsert({
      message_id: message.id, sender, command_text: phrase.slice(0, 500), status: "received",
    }, { onConflict: "message_id", ignoreDuplicates: true }).select("id,status").maybeSingle();
    if (logError || !logged || logged.status !== "received") return;
    const operation = beginWhatsAppOperation(db, sender, phrase, text => sendWhatsAppText(sender, text));
    if (!operation) {
      await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: "not_sent" }).eq("id", logged.id);
      return;
    }
    let sendingReport = false;
    let authorizedCommandPhrase = phrase;
    try {
      if (isRetryPdfCommand(phrase)) {
        const retry = await claimPdfRetry(sender);
        if (!retry) {
          operation.stopWaiting();
          const enabled = await isEnabledWhatsAppSender(db, sender);
          if (enabled) await sendWhatsAppText(sender, "لا يوجد PDF فاشل محفوظ لهذا الرقم أو لم تعد لديك صلاحية التقرير.");
          await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: enabled ? "sent" : "not_sent" }).eq("id", logged.id);
          return;
        }
        try {
          await sendWhatsAppReport(sender, "", { ...retry.report, formats: ["pdf"] });
          operation.stopWaiting();
          await finishPdfRetry(retry.id, true);
          await db.from("whatsapp_report_logs").update({ status: "success", send_status: "sent" }).eq("id", logged.id);
        } catch {
          operation.stopWaiting();
          await finishPdfRetry(retry.id, false);
          await db.from("whatsapp_report_logs").update({ status: "failed", send_status: "failed", error: "تعذرت إعادة PDF" }).eq("id", logged.id);
          try { await sendWhatsAppText(sender, "تعذرت إعادة PDF. حاول لاحقًا؛ تحقق أولًا إن كان الملف قد وصلك."); } catch { /* disconnected */ }
        }
        return;
      }
      const result = await evaluateReportRequest(sender, phrase, { saveInteraction: true });
      let sendStatus = "not_sent";
      if (result.status === "success") {
        sendingReport = "document" in result;
        if ("retryCommand" in result && typeof result.retryCommand === "string") authorizedCommandPhrase = result.retryCommand;
        const document = "document" in result ? result.document : undefined;
        let retryId: string | null = null;
        if (document && (!document.formats || document.formats.includes("pdf"))) {
          try { retryId = await savePdfRetry(sender, authorizedCommandPhrase, document); }
          catch { console.error("PDF retry snapshot unavailable"); }
        }
        try {
          await sendWhatsAppReport(sender, result.text, document);
          operation.stopWaiting();
          if (retryId) await finishPdfRetry(retryId, true);
        } catch (error) {
          if (retryId && error instanceof ReportFileDeliveryError && error.fileType === "PDF") {
            const available = await finishPdfRetry(retryId, false);
            throw new ReportFileDeliveryError("PDF", error, available);
          }
          if (retryId) await finishPdfRetry(retryId, true);
          throw error;
        }
        sendStatus = "sent";
      }
      operation.stopWaiting();
      await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: result.reportKey,
        branch_id: result.branch, source: result.source, status: result.status, send_status: sendStatus }).eq("id", logged.id);
    } catch (error) {
      operation.stopWaiting();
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
    } finally {
      operation.release();
    }
  }));
  return Response.json({ ok: true });
}
