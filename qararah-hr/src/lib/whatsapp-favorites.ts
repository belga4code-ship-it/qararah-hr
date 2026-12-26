import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CenterState } from "@/lib/whatsapp-centers";
const table = "whatsapp_favorites";
type Favorite = { slot: number; label: string; state: CenterState };
export async function readFavorites(phone: string): Promise<Favorite[]> {
  const { data, error } = await createAdminClient()
    .from(table)
    .select("slot,label,state")
    .eq("phone", phone)
    .order("slot");
  if (error) throw Error("favorites unavailable");
  return data || [];
}
export async function saveFavorite(phone: string, s: CenterState, label: string) {
  const rows = await readFavorites(phone);
  // Relative calendar presets move with the request date. Never save ERP rows or a changing rank.
  const state: CenterState = {
    step: "result",
    shortcut: s.shortcut,
    key: s.key,
    ids: s.ids,
    metric: s.metric,
    brief: s.brief,
    preset: s.preset,
    range: s.preset || s.brief ? undefined : s.range,
  };
  if (rows.some((r) => r.label === label)) return "التقرير موجود في المفضلة.";
  const slot = [1, 2, 3, 4, 5, 6, 7, 8].find((i) => !rows.some((r) => r.slot === i));
  if (!slot) return "المفضلة مليانة. افتح «المفضلة» واحذف تقرير قديم.";
  const { error } = await createAdminClient().from(table).insert({ phone, slot, label, state });
  if (error) throw Error("favorite insert failed");
  return "⭐ حفظنا التقرير. اكتب «المفضلة» باش تفتحه.";
}
export async function removeFavorite(phone: string, slot: number) {
  const { error } = await createAdminClient().from(table).delete().eq("phone", phone).eq("slot", slot);
  if (error) throw Error("favorite delete failed");
}
