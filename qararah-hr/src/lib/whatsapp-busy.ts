import type { createAdminClient } from "@/lib/supabase/admin";
import { centerInput, legacyRequests } from "@/lib/whatsapp-center-input";
import { canRunCommand, resolveReportCommand } from "@/lib/whatsapp-report-policy";

// Next can bundle the QR runtime and webhook separately in the same process.
const holder = globalThis as typeof globalThis & { __qararahWhatsAppBusy?: Set<string> };
const active = holder.__qararahWhatsAppBusy ??= new Set<string>();
type Database = ReturnType<typeof createAdminClient>;

async function enabledUser(db: Database, sender: string) {
  const { data: user, error } = await db.from("whatsapp_report_users")
    .select("enabled,branch_id,allowed_commands").eq("phone", sender).maybeSingle();
  return !error && user?.enabled === true ? user : null;
}

export async function isEnabledWhatsAppSender(db: Database, sender: string) {
  return Boolean(await enabledUser(db, sender));
}

async function mayNotify(db: Database, sender: string, phrase: string) {
  const user = await enabledUser(db, sender);
  if (!user) return false;
  const { data: commands, error: lookupError } = await db.from("whatsapp_report_commands")
    .select("phrase,report_key,branch_id,enabled");
  if (lookupError || !commands) return false;
  const command = resolveReportCommand(user, legacyRequests.get(centerInput(phrase)) || phrase, commands);
  // Contextual replies have no standalone command. Never include report details in this notice.
  return !command || canRunCommand(user, command);
}

export function beginWhatsAppOperation(db: Database, sender: string, phrase: string,
  send: (text: string) => Promise<unknown>) {
  if (!sender || active.has(sender)) return null;
  active.add(sender);
  let released = false;
  let waiting = true;
  const timer = setTimeout(async () => {
    try {
      if (await mayNotify(db, sender, phrase) && waiting)
        await send("جارٍ تجهيز طلبك، يرجى الانتظار قليلًا. لا حاجة لإعادة إرسال الطلب.");
    } catch { /* A courtesy notice must not interrupt delivery or expose provider errors. */ }
  }, 2000);
  function stopWaiting() {
    waiting = false;
    clearTimeout(timer);
  }
  function release() {
    if (released) return;
    released = true;
    stopWaiting();
    active.delete(sender);
  }
  return { stopWaiting, release };
}
