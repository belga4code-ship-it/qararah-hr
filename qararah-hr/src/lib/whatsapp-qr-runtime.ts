import { pilotSenderId, pilotPhone, isHealthButton, ownerButtonCommand } from "@/lib/whatsapp-owner";
import { ownerImage } from "@/lib/whatsapp-owner-image";
import { canUseSimplifiedChannel, readOwnerVoice, qrVoice } from "@/lib/whatsapp-owner-voice";
import { beginWhatsAppOperation, isEnabledWhatsAppSender } from "@/lib/whatsapp-busy";
import { isCenterInput } from "@/lib/whatsapp-center-input";
import { isCatalogRequest } from "@/lib/whatsapp-catalog-policy";
import { readBotCatalog } from "@/lib/whatsapp-catalog-drive";
import "server-only";
import QRCode from "qrcode";
import { WAMessageStatus, type WAMessageUpdate } from "@whiskeysockets/baileys";
import pino from "pino";
import makeWASocket, { getInteractiveResponse, downloadContentFromMessage, DisconnectReason, type WASocket, type WAMessage } from "@whiskeysockets/baileys";
import { createAdminClient } from "@/lib/supabase/admin";
import { evaluateReportRequest, normalizeCommand, normalizePhone } from "@/lib/whatsapp-reports";
import { canRunCommand, isHelpCommand, isRetryPdfCommand, isNumericReportCommand, isReportAlias, resolveReportCommand, splitWhatsAppText } from "@/lib/whatsapp-report-policy";
import { clearQrAuthState, readQrAuthState } from "@/lib/whatsapp-qr-auth";
import { createExcelReportFile, createPdfReportFile } from "@/lib/whatsapp-report-files";
import { branchChoice, branchDetailRequest, isBranchDetailMenu } from "@/lib/whatsapp-branch-dialogue-policy";
import { parseGroupInteraction } from "@/lib/whatsapp-group-interaction";
import { publicReportError, ReportFileDeliveryError } from "@/lib/whatsapp-report-errors";
import { savePdfRetry, finishPdfRetry, claimPdfRetry } from "@/lib/whatsapp-pdf-retry";
import { deliverIndependentFiles } from "@/lib/whatsapp-file-delivery";
import { randomUUID } from "node:crypto";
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

async function sendQrFile(jid: string, file: { bytes: Uint8Array; mimeType: string; fileName: string }) {
  const messageId = randomUUID().replaceAll("-", "").toUpperCase();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) {
      const until = Date.now() + 20000;
      while (runtime.status !== "connected" && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!runtime.socket || runtime.status !== "connected") throw new Error("اتصال واتساب غير متاح.");
    try {
      await runtime.socket.sendMessage(jid, { document: Buffer.from(file.bytes), mimetype: file.mimeType, fileName: file.fileName }, { messageId });
      return;
    } catch (error) {
      if (attempt || !/connection|closed|disconnect|timed? ?out/i.test(error instanceof Error ? error.message : "")) throw error;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }
}
async function sendQrReportToJid(socket: WASocket, jid: string, text: string, report?: ReportExport,
  context?: { sender: string; command: string; logId: string }) {
  for (const chunk of splitWhatsAppText(text)) await socket.sendMessage(jid, { text: chunk });
  if (!report) return;
  if (report.key === "top_customer_debts" || report.key === "actual_debt_preview") {
    try {
      const { debtImage } = await import("@/lib/whatsapp-top-debt-image");
      await socket.sendMessage(jid, { image: await debtImage(report), mimetype: "image/png" });
      return;
    } catch {
      if (report.key === "actual_debt_preview") {
        await socket.sendMessage(jid, { text: "تعذر إرسال الصورة. اكتب PDF لطلب الملف." });
        return;
      }
      await socket.sendMessage(jid, { text: "تعذر إرسال الصورة. بنحاول إرسال ملف PDF." }).catch(() => {});
    }
  }
  let retryId: string | null = null;
  if (context) try { retryId = await savePdfRetry(context.sender, context.command, report); } catch { console.error("PDF retry snapshot unavailable"); }
  const { errors } = await deliverIndependentFiles({
    kinds: report.formats,
    generate: kind => kind === "excel" ? createExcelReportFile(report) : createPdfReportFile(report),
    send: file => sendQrFile(jid, file),
    record: async delivery => { if (context) try {
      const result = await createAdminClient().from("whatsapp_report_logs").update({ file_delivery: delivery }).eq("id", context.logId);
      if (result.error) console.error("Failed to save file delivery status");
    } catch { console.error("Failed to save file delivery status"); } },
  });
  const excelError = errors.excel, pdfError = errors.pdf;
  if (!pdfError && retryId) { await finishPdfRetry(retryId, true); retryId = null; }
  if (pdfError) {
    const retryAvailable = retryId ? await finishPdfRetry(retryId, false) : false;
    throw new ReportFileDeliveryError("PDF", pdfError, retryAvailable);
  }
  if (excelError) throw new ReportFileDeliveryError("Excel", excelError);
}

// Track only the document ID for a claimed customer preview. No customer data in diagnostics.
async function sendPreview(socket: WASocket, jid: string, text: string, report: ReportExport, logId: string) {
  const file = await createPdfReportFile(report);
  const messageId = randomUUID().replaceAll("-", "").toUpperCase();
  const db = createAdminClient();
  let writes = Promise.resolve();
  const record = (stage: string) => {
    writes = writes.then(async () => {
      const pdf = { generate: "success", upload_send: stage, bytes: file.bytes.length,
        at: new Date().toISOString() };
      const result = await db.from("whatsapp_report_logs").update({
        file_delivery: { pdf, excel: { generate: "skipped", upload_send: "skipped" } }
      }).eq("id", logId).eq("report_key", "customer_preview");
      if (result.error) throw Error("Preview receipt unavailable");
    }).catch(() => { console.error("Preview receipt unavailable"); });
    return writes;
  };
  await record("running");
  if (runtime.socket !== socket || runtime.status !== "connected") throw Error("QR unavailable");
  for (const chunk of splitWhatsAppText(text)) await socket.sendMessage(jid, { text: chunk });
  let delivered = false;
  function stop() {
    clearTimeout(timeout);
    socket.ev.off("messages.update", onUpdate);
  }
  function onUpdate(updates: WAMessageUpdate[]) {
    if (!updates.some(({key,update}) => key.id === messageId && key.fromMe &&
        (update.status ?? 0) >= WAMessageStatus.DELIVERY_ACK)) return;
    delivered = true;
    stop();
    void record("delivered");
  }
  const timeout = setTimeout(stop, 15 * 60_000);
  timeout.unref();
  socket.ev.on("messages.update", onUpdate);
  try {
    await socket.sendMessage(jid, { document: file.bytes, mimetype: file.mimeType, fileName: file.fileName }, { messageId });
    if (!delivered) await record("success");
  } catch (error) {
    if (!delivered) await record("unconfirmed");
    throw error;
  }
}

export async function registeredManagers(phones: string[]) {
  const socket = runtime.socket;
  if (!socket || runtime.status !== "connected" || phones.length !== 6 ||
      phones.some(p => !/^\+2189\d{8}$/.test(p))) throw Error("Manager lookup unavailable");
  const contacts = await socket.onWhatsApp(...phones);
  if (!contacts || socket !== runtime.socket || runtime.status !== "connected") throw Error("Lookup interrupted");
  return phones.map(phone => contacts.some(r => r.exists && r.jid === phone.slice(1)+"@s.whatsapp.net"));
}

export async function sendManagerPreview(phone: string, caption: string, image?: Buffer, onDelivery?: () => Promise<void>) {
  if (!runtime.socket || runtime.status !== "connected" || !/^\+2189\d{8}$/.test(phone)) throw Error("QR unavailable");
  const socket = runtime.socket;
  const jid = phone.slice(1) + "@s.whatsapp.net";
  const body = image ? { image, caption, mimetype: "image/png" } : { text: caption };
  if (!onDelivery) { await socket.sendMessage(jid, body); return; }
  const messageId = randomUUID().replaceAll("-", "").toUpperCase();
  const stop = () => { clearTimeout(timer); socket.ev.off("messages.update", listen); };
  function listen(updates: WAMessageUpdate[]) {
    if (!updates.some(({ key, update }) => key.id === messageId && key.fromMe &&
        (update.status ?? 0) >= WAMessageStatus.DELIVERY_ACK)) return;
    stop();
    void onDelivery?.().catch(() => console.error("Trial receipt unavailable"));
  }
  const timer = setTimeout(stop, 15 * 60000);
  timer.unref();
  socket.ev.on("messages.update", listen);
  await socket.sendMessage(jid, body, { messageId });
}

export async function sendQrReport(phone: string, text: string, report?: ReportExport, previewLogId?: string) {
  if (!runtime.socket || runtime.status !== "connected") throw new Error("اتصال QR غير متاح لإرسال التقرير.");
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error("رقم المستلم غير صالح.");
  const jid = `${normalized.slice(1)}@s.whatsapp.net`;
  if (previewLogId && report?.key === "daily_customer_activity")
    return sendPreview(runtime.socket, jid, text, report, previewLogId);
  await sendQrReportToJid(runtime.socket, jid, text, report);
}

async function senderJid(socket: WASocket, message: WAMessage) {
  const jid = message.key.remoteJid || "";
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) return null;
  const phoneJid = jid.endsWith("@lid") ? await socket.signalRepository.lidMapping.getPNForLID(jid) : jid;
  const phone = normalizePhone((phoneJid || "").split("@")[0].split(":")[0]);
  return phone ? { jid, phone } : null;
}

async function handleMessage(socket: WASocket, message: WAMessage) {
  if (message.key.fromMe || !message.key.id || !message.message) return;
  const found = await senderJid(socket, message);
  if (!found) return;
  const audio = message.message.audioMessage;
  if (audio && !/@(s\.whatsapp\.net|lid)$/.test(found.jid)) return;
  const content = message.message;
  const interactive = content.listResponseMessage || content.templateButtonReplyMessage || content.buttonsResponseMessage || content.interactiveResponseMessage;
  const buttonId=interactive?getInteractiveResponse(content)?.id:undefined;
  const button=buttonId?ownerButtonCommand(buttonId,found.phone,typeof buttonId==="string"&&buttonId.startsWith("qararah.pilot.")?await pilotSenderId(createAdminClient(),found.phone):undefined):undefined;
  if (interactive && (!button || audio)) return;
  let phrase = audio ? "[voice]" : button || normalizeCommand(message.message.conversation || message.message.extendedTextMessage?.text || "");
  if (!phrase) return;
  const db = createAdminClient();
  const { data: settings } = await db.from("whatsapp_report_settings").select("enabled,provider").eq("id", true).single();
  if (!settings?.enabled || settings.provider !== "qr") return;
  const pdfPhrase = /^pdf(?: [1-9])?$/i.test(phrase);
  const trialPdf = pdfPhrase && found.phone.endsWith("4894") && Date.now() < Date.parse("2026-12-31T22:00:00Z")
    ? await (await import("./whatsapp-manager-trial")).trialPdf(db, found.phone, phrase) : undefined;
  const managerPdf = !!trialPdf || (process.env.WHATSAPP_MANAGER_DEBT === "true" && pdfPhrase);
  let trialSearch=false;
  if (audio || button) {
    if (!await canUseSimplifiedChannel(db, found.phone, audio ? "voice" : button && isHealthButton(button) ? "health" : "visual")) return;
  } else {
    const { data: commands } = await db.from("whatsapp_report_commands").select("phrase").eq("enabled", true);
    if (!managerPdf && !isCatalogRequest(phrase) && !isCenterInput(phrase) && !branchChoice(phrase) && !branchDetailRequest(phrase) && !isBranchDetailMenu(phrase) && !["إلغاء", "الغاء"].includes(phrase) && !parseGroupInteraction(phrase) && !isHelpCommand(phrase) && !isRetryPdfCommand(phrase) && !isNumericReportCommand(phrase) && !isReportAlias(phrase) &&
      !commands?.some(item => normalizeCommand(item.phrase) === phrase)) {
        if(phrase.length>96||(!/[\p{L}]/u.test(phrase) && !/^[0-9٠-٩۰-۹]{5,6}$/.test(phrase))||!pilotPhone(found.phone,await pilotSenderId(db,found.phone)))return;
        trialSearch=true;
      }
  }
  const { data: logged, error: logError } = await db.from("whatsapp_report_logs").upsert({
    message_id: `qr:${message.key.id}`, sender: found.phone, command_text: trialSearch ? "[pilot]" : phrase.slice(0, 500), status: "received",
  }, { onConflict: "message_id", ignoreDuplicates: true }).select("id,status").maybeSingle();
  if (logError || !logged || logged.status !== "received") return;
  const operation = beginWhatsAppOperation(db, found.phone, phrase, text => socket.sendMessage(found.jid, { text }));
  if (!operation) {
    await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: "not_sent" }).eq("id", logged.id);
    return;
  }
  let sendStarted = false;
  let authorizedCommandPhrase = phrase;
  try {
    if (audio) {
      operation.stopWaiting();
      const voice = await readOwnerVoice(() => qrVoice(audio, () => downloadContentFromMessage(audio, "audio", {
        options: { redirect: "error", signal: AbortSignal.timeout(15000), cache: "no-store" },
      })));
      if (!await canUseSimplifiedChannel(db, found.phone, "voice")) {
        await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: "not_sent" }).eq("id", logged.id);
        return;
      }
      if (voice.reply !== undefined) {
        await socket.sendMessage(found.jid, { text: voice.reply });
        await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: "sent" }).eq("id", logged.id);
        return;
      }
      phrase = voice.command;
    }
    if (managerPdf) {
      const daily = trialPdf ?? await (await import("./whatsapp-manager-schedule")).scheduledPdf(db, found.phone, phrase);
      if (daily) {
        const file = await (await import("./whatsapp-report-queue")).serializeReport(() => createPdfReportFile(daily.report));
        if (!await daily.allowed()) {
          await db.from("whatsapp_report_logs").update({status:"denied", send_status:"not_sent"}).eq("id", logged.id);
          return;
        }
        sendStarted = true;
        await sendQrFile(found.jid, file);
        await db.from("whatsapp_report_logs").update({status:"success",send_status:"sent",report_key:"actual_debt",branch_id:daily.report.branchId}).eq("id",logged.id);
        return;
      }
      if (phrase.includes(" ")) {
        await db.from("whatsapp_report_logs").update({status:"ignored",send_status:"not_sent"}).eq("id",logged.id);
        return;
      }
    }
    if (isRetryPdfCommand(phrase)) {
      const retry = await claimPdfRetry(found.phone);
      if (!retry) {
        operation.stopWaiting();
        const enabled = await isEnabledWhatsAppSender(db, found.phone);
        if (enabled) await socket.sendMessage(found.jid, { text: "لا يوجد PDF فاشل محفوظ لهذا الرقم أو لم تعد لديك صلاحية التقرير." });
        await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: enabled ? "sent" : "not_sent" }).eq("id", logged.id);
        return;
      }
      let generated = false;
      try {
        const file = await createPdfReportFile(retry.report); generated = true;
        await sendQrFile(found.jid, file);
        operation.stopWaiting();
        await finishPdfRetry(retry.id, true);
        await db.from("whatsapp_report_logs").update({ status: "success", send_status: "sent", file_delivery: { pdf: { generate: "success", upload_send: "success" } } }).eq("id", logged.id);
      } catch {
        operation.stopWaiting();
        await finishPdfRetry(retry.id, false);
        await db.from("whatsapp_report_logs").update({ status: "failed", send_status: "failed", file_delivery: { pdf: { generate: generated ? "success" : "failed", upload_send: generated ? "failed" : "pending" } }, error: "تعذرت إعادة PDF" }).eq("id", logged.id);
        try { await socket.sendMessage(found.jid, { text: "تعذرت إعادة PDF. حاول لاحقًا؛ تحقق أولًا إن كان الملف قد وصلك." }); } catch { /* disconnected */ }
      }
      return;
    }
    const result = await evaluateReportRequest(found.phone, phrase, { saveInteraction: true });
    if (result.reportKey === "help" || "listMenu" in result || "quickMenu" in result) operation.stopWaiting();
    if ((audio || button || "quickMenu" in result || "imageReport" in result) &&
        !await canUseSimplifiedChannel(db, found.phone, audio ? "voice" : result.reportKey==="branch_health" ? "health" : "visual")) {
      await db.from("whatsapp_report_logs").update({ status: "ignored", send_status: "not_sent" }).eq("id", logged.id);
      return;
    }
    let sendStatus = "not_sent";
    if (result.status === "success") {
      sendStarted = "document" in result;
      if ("retryCommand" in result && typeof result.retryCommand === "string") authorizedCommandPhrase = result.retryCommand;
      await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: result.reportKey, branch_id: result.branch, source: result.source }).eq("id", logged.id);
      const report = "imageReport" in result ? result.imageReport : undefined;
      const imageFirst = report?.key?.startsWith("pilot_");
      let textSent = false;
      const deliverText = async () => {
        if (textSent) return;
        textSent = true;
        await sendQrReportToJid(socket, found.jid, result.text,
              "document" in result ? result.document : undefined, { sender: found.phone, command: authorizedCommandPhrase, logId: logged.id });
      };
      if (!imageFirst) await deliverText();
      if (report) {
        try { await socket.sendMessage(found.jid, { image: await ownerImage(report), mimetype: "image/png" }); }
        catch { if (imageFirst) await deliverText(); }
      }
      if ("listMenu" in result && result.listMenu) {
        try { await socket.sendMessage(found.jid, { list: result.listMenu }); }
        catch { if (imageFirst) await deliverText(); }
      } else if ("quickMenu" in result && result.quickMenu) {
        try { await socket.sendMessage(found.jid, { replyButtons: result.quickMenu }); }
        catch { if (imageFirst) await deliverText(); }
      }
      if ("catalog" in result && result.catalog) {
        sendStarted = true;
        try { for (const color of result.catalog.colors) await sendQrFile(found.jid, await readBotCatalog(result.catalog.branch.id, color)); }
        catch (error) {
          operation.stopWaiting();
          await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: "catalog", branch_id: result.branch, source: result.source,
            status: "failed", send_status: "failed", error: error instanceof Error ? error.message.slice(0, 300) : "تعذر إرسال الكتالوج" }).eq("id", logged.id);
          try { await socket.sendMessage(found.jid, { text: "تعذر إكمال إرسال الكتالوج. تحقق من الملفات التي وصلتك وحاول لاحقًا أو تواصل مع الإدارة." }); } catch { }
          return;
        }
      }
      sendStatus = "sent";
    }
    operation.stopWaiting();
    await db.from("whatsapp_report_logs").update({ user_name: result.userName, report_key: result.reportKey,
      branch_id: result.branch, source: result.source, status: result.status, send_status: sendStatus }).eq("id", logged.id);
  } catch (error) {
    operation.stopWaiting();
    if (audio) {
      await db.from("whatsapp_report_logs").update({ status: "failed", send_status: "failed", error: "تعذر تنفيذ الطلب الصوتي" }).eq("id", logged.id);
      return;
    }
    let sendStatus = "failed";
    const [{ data: user }, { data: commands }] = await Promise.all([
      db.from("whatsapp_report_users").select("enabled,branch_id,allowed_commands").eq("phone", found.phone).maybeSingle(),
        db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled"),
    ]);
    const command = resolveReportCommand(user, authorizedCommandPhrase, commands || []);
    if (canRunCommand(user, command || null)) {
      try {
        await socket.sendMessage(found.jid, { text: sendStarted && !(error instanceof ReportFileDeliveryError) ?
          "تعذر إكمال إرسال التقرير. حاول لاحقًا أو تواصل مع الإدارة." : publicReportError(error) });
        sendStatus = "sent";
      } catch { /* Keep failure in the audit log. */ }
    }
    await db.from("whatsapp_report_logs").update({ status: "failed", send_status: sendStatus,
      error: error instanceof Error ? error.message.slice(0, 300) : "خطأ غير معروف" }).eq("id", logged.id);
  } finally {
    operation.release();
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
