import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { destination } from "./whatsapp-manager-schedule";
import { plan, localPlan } from "./whatsapp-manager-plan";
import { previewInvoices } from "./preview-invoice-reminders";
import { invoiceImage } from "./invoice-summary-image";
import { sendManagerPreview } from "./whatsapp-qr-runtime";

// Pin each approved manager independently of the browser and the live schedule grant.
const approved = {
  gr: "c3b6e3169429684ecf3f7e3c79a8c7e2013e8a0d3939f778142da34e988d0003",
  sabaa: "421576383d8cf299b7f8a80efd17cd81bf0bdb8cb22d33e35696c0752abb2168",
  ain_zara: "94035c248af9eee0dd98ff378e03dc443aeffb529f379ad6e4ca6416056cefbb",
  enbaak: "8b68d8b68ba73bf979b49557321ba384a983290e0b5becfcdd0c7126cfca4ffb",
  wadi_al_rabee: "4357d9d028f71701a1ae234d698d414c823701b7340027987113ab170a287ffc",
  tameer: "fee50bd6ef3fc7a0cbeb31a9f23167a05e82723c874ce2cb6980ce9265113d38",
} as const;

async function resolveManager(branch: unknown) {
  const slot = plan.find((s) => s[0] === branch && s[0] !== "combined");
  if (!slot) return null;
  const db = createAdminClient();
  const target = await destination(db, slot);
  if (!target || createHash("sha256").update(target.phone).digest("hex") !== approved[slot[2]]) return null;
  return { db, slot, target };
}

export async function invoiceRecipient(branch: unknown) {
  const verified = await resolveManager(branch);
  if (!verified) return null;
  return { name: verified.target.name, suffix: verified.target.phone.slice(-4) };
}

type Selection = { branch: string; index: number; exactMilestones: boolean; expected: string; requestId: string };
export async function sendInvoiceTest({ branch, index, exactMilestones, expected, requestId }: Selection) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    typeof exactMilestones !== "boolean" ||
    typeof expected !== "string"
  )
    return "اختر رسالة من المعاينة.";
  if (
    typeof requestId !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId)
  )
    return "حدّث الصفحة وأعد المعاينة.";
  if (
    !expected ||
    (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" &&
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true")
  )
    return "قراءة الفواتير غير متاحة.";
  const verified = await resolveManager(branch);
  if (!verified) return "تحقق من اتصال البوت وصلاحية مدير الفرع ورقمه.";
  const { db, slot, target } = verified;
  const preview = await previewInvoices(slot[0], exactMilestones);
  if (
    !preview ||
    preview.invalid ||
    preview.today !== localPlan(new Date()).day ||
    preview.managers[index] !== expected
  )
    return "تغيرت بيانات الفواتير أو لم تكتمل. أعد المعاينة.";
  const image = await invoiceImage(preview.summaries[index]);
  const logs = () => db.from("whatsapp_report_logs");
  const claim = await logs()
    .insert({
      message_id: "invoice-test:" + slot[0] + ":" + requestId,
      sender: target.phone,
      user_name: target.name,
      command_text: "اختبار تنبيه " + slot[1] + " · رسالة " + (index + 1),
      branch_id: slot[0],
      report_key: "invoice_reminders",
      source: "ERPNext",
      status: "received",
    })
    .select("id")
    .single();
  if (claim.error?.code === "23505") return "سبق تسجيل محاولة الاختبار. راجع السجل قبل أي إجراء.";
  if (claim.error || !claim.data) return "تعذر تسجيل الاختبار. لم يتم الإرسال.";
  let sent = false;
  try {
    if ((await destination(db, slot))?.phone === target.phone && preview.today === localPlan(new Date()).day) {
      await sendManagerPreview(
        target.phone,
        "اختبار ببيانات حقيقية · عينة للمراجعة فقط\n" + preview.managers[index],
        image,
      );
      sent = true;
    }
  } finally {
    const saved = await logs()
      .update({
        status: sent ? "success" : "failed",
        send_status: sent ? "sent" : "failed",
      })
      .eq("id", claim.data.id);
    if (saved.error) throw Error("Test log unavailable");
  }
  return sent ? null : "تغيرت صلاحية الإرسال أو التاريخ. لم يتم الإرسال.";
}
