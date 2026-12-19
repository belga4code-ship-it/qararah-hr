// Restore the QR socket when the persistent Node server restarts.
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.WHATSAPP_QR_ALLOWED !== "true") return;
  setTimeout(() => {
    void (async () => {
      const { createAdminClient } = await import("@/lib/supabase/admin");
      const { startQrConnection } = await import("@/lib/whatsapp-qr-runtime");
      const db = createAdminClient();
      const { data } = await db.from("whatsapp_report_settings").select("enabled,provider,phone_number").eq("id", true).single();
      if (data?.enabled && data.provider === "qr" && data.phone_number) await startQrConnection(data.phone_number);
    })().catch(() => { /* The dashboard reports connection errors; retry from there. */ });
  }, 1000);
}
