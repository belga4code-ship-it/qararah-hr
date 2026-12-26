import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { canRunCommand, resolveReportCommand } from "@/lib/whatsapp-report-policy";
import type { ReportExport } from "@/lib/whatsapp-report-export";

// Private, short-lived report snapshot. It is never returned by the admin logs endpoint.
export async function savePdfRetry(sender: string, command: string, report: ReportExport) {
  const db = createAdminClient();
  // Expired snapshots are removed opportunistically; access also checks expiry.
  await db.from("whatsapp_pdf_retries").delete().lt("expires_at", new Date().toISOString());
  const { data, error } = await db.from("whatsapp_pdf_retries").insert({ sender, command_text: command,
    state: "pending", report_payload: report, expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() }).select("id").single();
  if (error || !data) throw new Error("تعذر حفظ نسخة إعادة PDF.");
  return data.id as string;
}
export async function finishPdfRetry(id: string, sent: boolean) {
  const db = createAdminClient();
  const result = sent ? await db.from("whatsapp_pdf_retries").delete().eq("id", id) :
    await db.from("whatsapp_pdf_retries").update({ state: "failed", lease_until: null }).eq("id", id);
  return !result.error;
}
export async function claimPdfRetry(sender: string) {
  const db = createAdminClient();
  const now = new Date().toISOString();
  const { data: row, error } = await db.from("whatsapp_pdf_retries")
    .select("id,command_text,report_payload").eq("sender", sender).eq("state", "failed").gt("expires_at", now)
    .or(`lease_until.is.null,lease_until.lt.${now}`).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("تعذر البحث عن ملف PDF المحفوظ.");
  if (!row) return null;
  const [{ data: user }, { data: commands }] = await Promise.all([
    db.from("whatsapp_report_users").select("enabled,branch_id,allowed_commands").eq("phone", sender).maybeSingle(),
    db.from("whatsapp_report_commands").select("phrase,report_key,branch_id,enabled"),
  ]);
  const extra = row.report_payload?.retryPermissions;
  if (extra !== undefined && (!Array.isArray(extra) || !extra.length || extra.length > 14 ||
      extra.some((value: unknown) => typeof value !== "string" || !value))) return null;
  const required: string[] = [...new Set<string>([row.command_text, ...(extra || [])])];
  if (!required.every(phrase => canRunCommand(user, resolveReportCommand(user, phrase, commands || [])))) return null;
  const { data: claimed, error: claimError } = await db.from("whatsapp_pdf_retries")
    .update({ state: "pending", lease_until: new Date(Date.now() + 3 * 60 * 1000).toISOString() })
    .eq("id", row.id).eq("sender", sender).eq("state", "failed").or(`lease_until.is.null,lease_until.lt.${now}`).select("id").maybeSingle();
  if (claimError) throw new Error("تعذر حجز ملف PDF للإعادة.");
  if (!claimed) return null;
  return { id: row.id as string, report: row.report_payload as ReportExport };
}
