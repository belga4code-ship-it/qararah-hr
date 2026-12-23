import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ReportContext } from "@/lib/whatsapp-group-interaction";

export async function saveGroupContext(context: Omit<ReportContext, "expires_at">) {
  const db = createAdminClient();
  const { error } = await db.from("whatsapp_report_contexts").upsert({ ...context,
    expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(), updated_at: new Date().toISOString() },
  { onConflict: "sender" });
  if (!error) try { await db.from("whatsapp_report_contexts").delete().lt("expires_at", new Date().toISOString()); } catch { /* expiration is still enforced on reads */ }
  return !error;
}
export async function readGroupContext(sender: string): Promise<ReportContext | null> {
  const { data, error } = await createAdminClient().from("whatsapp_report_contexts")
    .select("sender,command_phrase,branch_id,from_date,as_of,groups,expires_at")
    .eq("sender", sender).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) throw new Error("تعذر قراءة سياق التقرير.");
  return data as ReportContext | null;
}
