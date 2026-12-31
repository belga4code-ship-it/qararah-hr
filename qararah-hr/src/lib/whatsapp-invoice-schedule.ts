import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { plan, localPlan } from "./whatsapp-manager-plan";
import { destination } from "./whatsapp-manager-schedule";
import { invoiceImage } from "./invoice-summary-image";
import { sendManagerPreview } from "./whatsapp-qr-runtime";
import { previewInvoices } from "./preview-invoice-reminders";

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tripoli",
  hourCycle: "h23",
  hour: "2-digit",
  minute: "2-digit",
});
export function reminderWindow(now: Date) {
  const [hours, minutes] = clock.format(now).split(":").map(Number);
  if (hours < 10 || hours >= 12) return;
  const slot = plan[(hours - 10) * 4 + Math.floor(minutes / 15)];
  if (!slot || slot[0] === "combined") return;
  return { slot, day: localPlan(now).day };
}

const enabled = () =>
  process.env.WHATSAPP_INVOICE_REMINDERS === "true" && process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true";
export async function sendInvoiceBatch(now = new Date()) {
  const window = reminderWindow(now);
  if (!enabled() || !window) return;
  const { slot, day } = window;
  const db = createAdminClient();
  const target = await destination(db, slot);
  if (!target) return;
  const key = "invoice-reminders:" + day + ":" + slot[0];
  const logs = () => db.from("whatsapp_report_logs");
  const prior = await logs().select("id").eq("message_id", key).maybeSingle();
  if (prior.error || prior.data) return;
  const result = await previewInvoices(slot[0]);
  if (!result || result.today !== day || result.invalid) throw Error("Incomplete invoice review");
  const allowed = async () =>
    enabled() &&
    reminderWindow(new Date())?.slot[0] === slot[0] &&
    localPlan(new Date()).day === day &&
    (await destination(db, slot))?.phone === target.phone;
  if (!(await allowed())) return;
  // One unique claim per branch/day. Never replay a partially delivered list.
  const claim = await logs()
    .insert({
      message_id: key,
      sender: target.phone,
      user_name: target.name,
      command_text: "متابعة فواتير الفرع",
      branch_id: slot[0],
      report_key: "invoice_reminders",
      source: "ERPNext",
      status: result.managers.length ? "received" : "ignored",
    })
    .select("id")
    .single();
  if (claim.error?.code === "23505") return;
  if (claim.error || !claim.data) throw Error("Reminder claim failed");
  if (!result.managers.length) return;
  let sent = 0;
  try {
    for (const [i, text] of result.managers.entries()) {
      const image = await invoiceImage(result.summaries[i]);
      if (!(await allowed())) throw Error("Scope changed");
      await sendManagerPreview(target.phone, text, image);
      sent++;
    }
  } finally {
    const complete = sent === result.managers.length;
    const saved = await logs()
      .update({
        status: complete ? "success" : "failed",
        send_status: complete ? "sent" : "failed",
        error: complete ? null : "تم إرسال " + sent + " من " + result.managers.length,
      })
      .eq("id", claim.data.id);
    if (saved.error) throw Error("Reminder log failed");
  }
}

export function startInvoiceSchedule() {
  async function tick() {
    try {
      await sendInvoiceBatch();
    } catch {
      console.error("Branch invoice reminder unavailable");
    } finally {
      setTimeout(tick, 60000).unref();
    }
  }
  void tick();
}
