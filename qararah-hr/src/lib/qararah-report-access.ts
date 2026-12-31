import "server-only";
import { createClient } from "@/lib/supabase/server";

// The confirmed Belga account in the Qararah HR Supabase project.
export const QARARAH_REPORT_VIEWER_ID = "4bd993ca-cd63-41df-9d40-10635c5e7119";

async function readAccess(scope: "reports" | "stock") {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  if (user.id === QARARAH_REPORT_VIEWER_ID) return { supabase, user, canManage: true };

  // The same database check protects report rows and verifies the active HR link.
  const { data, error } = await supabase.rpc("is_qararah365_reader");
  if (error) return null;
  if (data !== true) {
    if (scope !== "stock") return null;
    const { data: profile, error: profileError } = await supabase.from("profiles")
      .select("id,employees!profiles_employee_id_fkey!inner(status)")
      .eq("id", user.id).contains("additional_permissions", ["qararah365.stock"])
      .eq("employees.status", "active").maybeSingle();
    if (profileError || profile?.id !== user.id) return null;
  }
  return { supabase, user, canManage: false };
}

export function qararahReportReader() {
  return readAccess("reports");
}

export function qararahStockReader() {
  return readAccess("stock");
}

// Existing callers include WhatsApp, OAuth, sync and write operations. Keep them owner-only.
export async function qararahReportUser() {
  const access = await qararahReportReader();
  return access?.canManage ? access : null;
}

export async function canViewQararahReports() {
  return Boolean(await qararahReportUser());
}
