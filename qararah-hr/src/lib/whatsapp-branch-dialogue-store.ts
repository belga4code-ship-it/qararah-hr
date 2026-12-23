import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

export type BranchDialogue = { sender: string; report_key: string; request_text: string;
  state: "pending" | "processing" | "ready"; nonce: string; branch_ids: string[]; expires_at: string };
const expiry = () => new Date(Date.now() + 15 * 60 * 1000).toISOString();
export async function beginBranchDialogue(sender: string, reportKey: string, requestText: string) {
  const db = createAdminClient();
  const { error } = await db.from("whatsapp_branch_dialogues").upsert({ sender, report_key: reportKey,
    request_text: requestText.slice(0, 500), state: "pending", nonce: randomUUID(), branch_ids: [],
    expires_at: expiry(), updated_at: new Date().toISOString() }, { onConflict: "sender" });
  if (error) throw new Error("تعذر بدء اختيار الفرع.");
  try { await db.from("whatsapp_branch_dialogues").delete().lt("expires_at", new Date().toISOString()); } catch { /* expiry checked on reads */ }
}
export async function readBranchDialogue(sender: string): Promise<BranchDialogue | null> {
  const { data, error } = await createAdminClient().from("whatsapp_branch_dialogues")
    .select("sender,report_key,request_text,state,nonce,branch_ids,expires_at").eq("sender", sender)
    .gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) throw new Error("تعذر قراءة اختيار الفرع.");
  return data as BranchDialogue | null;
}
export async function claimBranchDialogue(session: BranchDialogue) {
  const { data, error } = await createAdminClient().from("whatsapp_branch_dialogues").update({ state: "processing" })
    .eq("sender", session.sender).eq("state", "pending").eq("nonce", session.nonce)
    .gt("expires_at", new Date().toISOString()).select("sender").maybeSingle();
  if (error) throw new Error("تعذر حجز اختيار الفرع.");
  return Boolean(data);
}
export async function finishBranchDialogue(session: BranchDialogue, branches: string[] | null) {
  const db = createAdminClient();
  const query = branches ? db.from("whatsapp_branch_dialogues").update({ state: "ready", branch_ids: branches,
    expires_at: expiry(), updated_at: new Date().toISOString() }) : db.from("whatsapp_branch_dialogues").delete();
  const { data, error } = await query.eq("sender", session.sender).eq("nonce", session.nonce).eq("state", "processing")
    .select("sender").maybeSingle();
  return !error && Boolean(data);
}
export async function cancelBranchDialogue(sender: string) {
  const { error } = await createAdminClient().from("whatsapp_branch_dialogues").delete().eq("sender", sender);
  if (error) throw new Error("تعذر إلغاء اختيار الفرع.");
}
