import "server-only";
import { createClient } from "@/lib/supabase/server";

// The confirmed Belga account in the Qararah HR Supabase project.
export const QARARAH_REPORT_VIEWER_ID = "4bd993ca-cd63-41df-9d40-10635c5e7119";

export async function qararahReportReader() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  if (user.id === QARARAH_REPORT_VIEWER_ID) return { supabase, user, canManage: true };
  if (user.email?.toLowerCase() !== "esaa@qararah.test") return null;

  // The same database check protects report rows and verifies the active HR link.
  const { data, error } = await supabase.rpc("is_qararah365_reader");
  if (error || data !== true) return null;
  return { supabase, user, canManage: false };
}

// Existing callers include WhatsApp, OAuth, sync and write operations. Keep them owner-only.
export async function qararahReportUser() {
  const access = await qararahReportReader();
  return access?.canManage ? access : null;
}

export async function canViewQararahReports() {
  return Boolean(await qararahReportUser());
}
