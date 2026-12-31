import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { destination } from "./whatsapp-manager-schedule";
import { plan, localPlan } from "./whatsapp-manager-plan";
import { previewInvoices } from "./preview-invoice-reminders";
import { invoiceImage } from "./invoice-summary-image";
import { sendManagerPreview } from "./whatsapp-qr-runtime";

export async function testTameer(expected: string, requestId: string) {
  if (
    typeof requestId !== "string" ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId)
  )
    return "حدّث الصفحة وأعد المعاينة.";
  const slot = plan.find((s) => s[0] === "tameer");
  if (
    !slot ||
    !expected ||
    (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED !== "true" &&
      process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT !== "true")
  )
    return "قراءة الفواتير غير متاحة.";
  const db = createAdminClient();
  const target = await destination(db, slot);
  if (
    !target ||
    createHash("sha256").update(target.phone).digest("hex") !==
      "fee50bd6ef3fc7a0cbeb31a9f23167a05e82723c874ce2cb6980ce9265113d38"
  )
    return "تحقق من اتصال البوت وصلاحية مدير التعمير ورقمه.";
  const preview = await previewInvoices("tameer", true);
  if (
    !preview ||
    preview.invalid ||
    preview.today !== localPlan(new Date()).day ||
    preview.managers[0] !== expected
  )
    return "تغيرت بيانات الفواتير أو لم تكتمل. أعد المعاينة.";
  const image = await invoiceImage(preview.summaries[0]);
  const logs = () => db.from("whatsapp_report_logs");
  const claim = await logs()
    .insert({
      message_id: "invoice-test:tameer:" + requestId,
      sender: target.phone,
      user_name: target.name,
      command_text: "اختبار تنبيه التعمير",
      branch_id: "tameer",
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
        "اختبار ببيانات حقيقية · عينة للمراجعة فقط\n" + preview.managers[0],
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
