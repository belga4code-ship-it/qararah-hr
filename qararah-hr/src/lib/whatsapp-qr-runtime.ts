import "server-only";
import QRCode from "qrcode";
import pino from "pino";
import makeWASocket, { DisconnectReason, type WASocket, type WAMessage } from "@whiskeysockets/baileys";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizeCommand, normalizePhone } from "@/lib/whatsapp-reports";
import { canRunCommand, isHelpCommand, isNumericReportCommand, isReportAlias, resolveReportCommand, splitWhatsAppText } from "@/lib/whatsapp-report-policy";
import { clearQrAuthState, readQrAuthState } from "@/lib/whatsapp-qr-auth";
import { createExcelReportFile, createPdfReportFile } from "@/lib/whatsapp-report-files";
import { publicReportError, ReportFileDeliveryError } from "@/lib/whatsapp-report-errors";
import type { ReportExport } from "@/lib/whatsapp-report-export";

type QrRuntime = { socket: WASocket | null; status: "disconnected" | "connecting" | "qr" | "connected";
  qrImage: string | null; lastConnectedAt: string | null; error: string | null; starting: Promise<void> | null };
const holder = globalThis as typeof globalThis & { __qararahQrRuntime?: QrRuntime };
const runtime = holder.__qararahQrRuntime ??= { socket: null, status: "disconnected", qrImage: null,
  lastConnectedAt: null, error: null, starting: null };

export function qrStatus() {
  return { status: runtime.status, qrImage: runtime.qrImage, lastConnectedAt: runtime.lastConnectedAt, error: runtime.error };
}

export async function sendQrText(phone: string, body: string) {
  if (!runtime.socket || runtime.status !== "connected") throw new Error("اتصال QR غير متاح لإرسال رسالة الاختبار.");
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error("رقم المستلم غير صالح.");
  await runtime.socket.sendMessage(`${normalized.slice(1)}@s.whatsapp.net`, { text: body });
}

async function sendQrReportToJid(socket: WASocket, jid: string, text: string, report?: ReportExport) {
  for (const chunk of splitWhatsAppText(text)) await socket.sendMessage(jid, { text: chunk });
  if (!report) return;
  try {
    const excel = await createExcelReportFile(report);
    await socket.sendMessage(jid, { document: excel.bytes, mimetype: excel.mimeType,
      fileName: excel.fileName });
  } catch (error) { throw new ReportFileDeliveryError("Excel", error); }
  try {
    const pdf = await createPdfReportFile(report);
    await socket.sendMessage(jid, { document: pdf.bytes, mimetype: pdf.mimeType,
      fileName: pdf.fileName });
  } catch (error) { throw new ReportFileDeliveryError("PDF", error); }
}

export async function sendQrReport(phone: string, text: string, report?: ReportExport) {
  if (!runtime.socket || runtime.status !== "connected") throw new Error("اتصال QR غير متاح لإرسال التقرير.");
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error("رقم المستلم غير صالح.");
  await sendQrReportToJid(runtime.socket, `${normalized.slice(1)}@s.whatsapp.net`, text, report);
}

async function senderJid(socket: WASocket, message: WAMessage) {
  const jid = message.key.remoteJid || "";
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) return null;
  const phoneJid = jid.endsWith("@lid") ? await socket.signalRepository.lidMapping.getPNForLID(jid) : jid;
  const phone = normalizePhone((phoneJid || "").split("@")[0]);
  return phone ? { jid, phone } : null;
}

async function handleMessage(socket: WASocket, message: WAMessage) {
  if (message.key.fromMe || !message.key.id || !message.message) return;
  const found = await senderJid(socket, message);
  if (!found) return;
  const phrase = normalizeCommand(message.message.conversation || message.message.extendedTextMessage?.text || "");
  if (!phrase) return;
  const db = createAdminClient();
  const { data: settings } = await db.from("whatsapp_report_settings").select("enabled,provider").eq("id", true).single();
  if (!settings?.enabled || settings.provider !== "qr") return;
  const { data: commands } = await db.from("whatsapp_report_commands").select("phrase").eq("enabled", true);
  if (!isHelpCommand(phrase) && !isNumericReportCommand(phrase) && !isReportAlias(phrase) &&
    !commands?.some(item => normalizeCommand(item.phrase) === phrase)) return;
  const { data: logged, error: logError } = await db.from("whatsapp_report_logs").upsert({
    message_id: `qr:${message.key.id}`, sender: found.phone, command_text: phrase.slice(0, 500), status: "received",
  }, { onConflict: "message_id", ignoreDuplicates: true }).select("id,status").maybeSingle();
  if (logError || !logged || logged.status !== "received") return;
  let sendStarted = false;
  try {
    const result = await evaluateReportRequest(found.phone, phrase);
    let sendStatus = "not_sent";
    if (result.status === "success") {
      sendStarted = "document" in result;
      await sendQrReportToJid(socket, found.jid, result.text,
        "document" in result ? result.document : undefined);
      sendStatus = "sent";
    }
    await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: result.reportKey,
      branch_id: result.branch, source: result.source, status: result.status, send_status: sendStatus }).eq("id", logged.id);
  } catch (error) {
    let sendStatus = "failed";
    const [{ data: user }, { data: commands }] = await Promise.all([
      db.from("whatsapp_report_users").select("enabled,branch_id,allowed_commands").eq("phone", found.phone).maybeSingle(),
        db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled"),
    ]);
    const command = resolveReportCommand(user, phrase, commands || []);
    if (canRunCommand(user, command || null)) {
      try {
        await socket.sendMessage(found.jid, { text: sendStarted && !(error instanceof ReportFileDeliveryError) ?
          "تعذر إكمال إرسال التقرير. حاول لاحقًا أو تواصل مع الإدارة." : publicReportError(error) });
        sendStatus = "sent";
      } catch { /* Keep failure in the audit log. */ }
    }
    await db.from("whatsapp_report_logs").update({ status: "failed", send_status: sendStatus,
      error: error instanceof Error ? error.message.slice(0, 300) : "خطأ غير معروف" }).eq("id", logged.id);
  }
}

export async function startQrConnection(expectedPhone: string) {
  if (process.env.WHATSAPP_QR_ALLOWED !== "true") throw new Error("فعّل WHATSAPP_QR_ALLOWED على الخادم لهذا الرقم التجريبي أولًا.");
  if (!expectedPhone) throw new Error("رقم البوت غير محدد.");
  if (runtime.status === "connected" || runtime.status === "qr" || runtime.starting) return runtime.starting;
  if (runtime.socket) {
    await runtime.socket.end(undefined);
    runtime.socket = null;
  }
  runtime.status = "connecting"; runtime.error = null; runtime.qrImage = null;
  runtime.starting = (async () => {
    const { state, saveCreds } = await readQrAuthState();
    const socket = makeWASocket({ auth: state, logger: pino({ level: "silent" }),
      autoConnect: false, reconnect: true, browser: ["Qararah HR", "Chrome", "1.0"] });
    runtime.socket = socket;
    socket.ev.on("creds.update", () => { void saveCreds().catch(() => { runtime.error = "تعذر حفظ جلسة واتساب."; }); });
    socket.ev.on("connection.update", update => {
      if (runtime.socket !== socket) return;
      if (update.qr) void QRCode.toDataURL(update.qr, { errorCorrectionLevel: "M", margin: 2 })
        .then(image => { runtime.qrImage = image; runtime.status = "qr"; });
      if (update.connection === "open") {
        const connectedPhone = normalizePhone((socket.user?.id || "").split(":")[0].split("@")[0]);
        if (connectedPhone !== expectedPhone) {
          runtime.error = "رقم واتساب الممسوح لا يطابق رقم البوت التجريبي.";
          void disconnectQrConnection(true);
          return;
        }
        runtime.status = "connected"; runtime.qrImage = null; runtime.lastConnectedAt = new Date().toISOString(); runtime.error = null;
      }
      if (update.connection === "close") {
        runtime.status = "connecting"; runtime.qrImage = null;
        const code = (update.lastDisconnect?.error as { output?: { statusCode?: number } })?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) runtime.status = "disconnected";
        runtime.error = code === DisconnectReason.loggedOut ? "انتهت الجلسة. أعد مسح QR." : "انقطع الاتصال، جاري إعادة المحاولة.";
      }
    });
    socket.ev.on("messages.upsert", ({ messages, type }) => {
      if (type === "notify") for (const message of messages) void handleMessage(socket, message).catch(() => {
        runtime.error = "تعذرت معالجة رسالة واردة.";
      });
    });
    void socket.connect().catch(error => { runtime.status = "disconnected";
      runtime.error = error instanceof Error ? error.message : "تعذر الاتصال بواتساب."; });
  })().catch(error => { runtime.status = "disconnected"; runtime.error = error instanceof Error ? error.message : "تعذر بدء الاتصال.";
    runtime.socket = null; throw error; }).finally(() => { runtime.starting = null; });
  return runtime.starting;
}

export async function disconnectQrConnection(logout: boolean) {
  const socket = runtime.socket;
  runtime.socket = null; runtime.status = "disconnected"; runtime.qrImage = null;
  if (socket) {
    if (logout) await socket.logout();
    else await socket.end(undefined);
  }
  if (logout) await clearQrAuthState();
}
