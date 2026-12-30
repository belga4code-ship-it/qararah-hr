// Restore the QR socket when the persistent Node server restarts.
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.WHATSAPP_QR_ALLOWED !== "true") return;
  if (process.env.NEXT_PHASE !== "phase-production-build" && process.env.WHATSAPP_BRANCH_MONITOR === "true") {
    void import("@/lib/whatsapp-branch-monitor").then(({ startBranchMonitor }) => startBranchMonitor())
      .catch(() => console.error("Branch monitor could not start."));
  }
  if (process.env.NEXT_PHASE !== "phase-production-build" && process.env.WHATSAPP_OWNER_SCHEDULE === "true") {
    void import("@/lib/whatsapp-owner-schedule").then(({ startOwnerSchedule }) => startOwnerSchedule())
      .catch(() => console.error("Owner schedule could not start."));
  }
  if (process.env.RENDER_EXTERNAL_HOSTNAME === "qararah-hr.onrender.com" &&
      process.env.RENDER_WEB_CONCURRENCY && process.env.NEXT_PHASE !== "phase-production-build") {
    if (process.env.WHATSAPP_MANAGER_DEBT !== "true" && Date.now() < Date.parse("2026-12-31T04:30:00+02:00")) {
      void import("@/lib/whatsapp-manager-trial").then(({ startTrial }) => startTrial())
        .catch(() => console.error("Debt trial unavailable"));
    }
    if (process.env.WHATSAPP_MANAGER_DEBT === undefined) {
      void import("@/lib/whatsapp-manager-schedule").then(m => m.startRestrictedLaunch())
        .catch(() => console.error("Manager verification unavailable"));
    }
    if (process.env.WHATSAPP_MANAGER_DEBT === "true") {
      void import("@/lib/whatsapp-manager-schedule").then(({ startManagerSchedule }) => startManagerSchedule())
        .catch(() => console.error("Manager schedule could not start."));
    }
    if (["sample","true","daily"].includes(process.env.WHATSAPP_CUSTOMER_ALERTS || "")) {
      void import("@/lib/whatsapp-customer-alerts").then(({ startCustomerAlerts }) => startCustomerAlerts())
        .catch(() => console.error("Customer alerts could not start."));
    }
    void import("@/lib/whatsapp-daily-debt").then(({ startDailyDebtSchedule }) => startDailyDebtSchedule())
      .catch(() => console.error("Daily debt schedule could not start."));
  }
  setTimeout(() => {
    void (async () => {
      const { createAdminClient } = await import("@/lib/supabase/admin");
      const { startQrConnection } = await import("@/lib/whatsapp-qr-runtime");
      const db = createAdminClient();
      const { data } = await db.from("whatsapp_report_settings").select("provider,phone_number").eq("id", true).single();
      if (data?.provider === "qr" && data.phone_number) {
        const { count } = await db.from("whatsapp_report_auth").select("name", { count: "exact", head: true }).eq("name", "creds");
        if (count) await startQrConnection(data.phone_number);
      }
    })().catch(() => { /* The dashboard reports connection errors; retry from there. */ });
  }, 1000);
}
