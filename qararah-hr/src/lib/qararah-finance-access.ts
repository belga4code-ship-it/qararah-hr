import "server-only";
import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";

export async function financeUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await loadAccessProfile<{ role: string | null }>(supabase, user.id, "role,user_roles", "role");
  const roles = [data?.role, ...(data?.user_roles ?? [])];
  return roles.some(role => role && ["admin", "hr", "accountant"].includes(role)) ? { supabase, user } : null;
}
