import { createClient } from "@/lib/supabase/server";
import { loadAccessProfile } from "@/lib/supabase/profile";

export async function canManageSalesDrive() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data: profile } = await loadAccessProfile<{ role: string | null }>(
    supabase,
    user.id,
    "role,user_roles",
    "role",
  );
  const roles = [profile?.role, ...((profile?.user_roles as string[] | null) ?? [])];
  return roles.some((role) => role === "admin" || role === "hr");
}
