import "server-only";
import { createClient } from "@/lib/supabase/server";

// The confirmed Belga account in the Qararah HR Supabase project.
export const QARARAH_REPORT_VIEWER_ID = "4bd993ca-cd63-41df-9d40-10635c5e7119";

export async function qararahReportUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id !== QARARAH_REPORT_VIEWER_ID) return null;
  return { supabase, user };
}

export async function canViewQararahReports() {
  return Boolean(await qararahReportUser());
}
