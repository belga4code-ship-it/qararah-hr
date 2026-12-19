// Restore the QR socket when the persistent Node server restarts.
export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.WHATSAPP_QR_ALLOWED !== "true") return;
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
