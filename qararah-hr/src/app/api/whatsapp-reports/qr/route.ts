import { qararahReportUser } from "@/lib/qararah-report-access";
import { createAdminClient } from "@/lib/supabase/admin";
import { disconnectQrConnection, qrStatus, startQrConnection } from "@/lib/whatsapp-qr-runtime";

async function authorized() { return Boolean(await qararahReportUser()); }

export async function GET() {
  if (!await authorized()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  return Response.json(qrStatus(), { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!await authorized()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const input = await request.json().catch(() => null);
  if (!input || !["start", "disconnect", "logout"].includes(input.action))
    return Response.json({ error: "إجراء غير معروف." }, { status: 400 });
  const db = createAdminClient();
  try {
    if (input.action === "start") {
      const { data } = await db.from("whatsapp_report_settings").select("phone_number").eq("id", true).single();
      if (!data?.phone_number) throw new Error("رقم البوت غير محدد.");
      await db.from("whatsapp_report_settings").update({ provider: "qr", enabled: false, updated_at: new Date().toISOString() }).eq("id", true);
      await startQrConnection(data.phone_number);
    } else {
      await db.from("whatsapp_report_settings").update({ enabled: false, updated_at: new Date().toISOString() }).eq("id", true);
      await disconnectQrConnection(input.action === "logout");
    }
    return Response.json(qrStatus());
  } catch (error) { return Response.json({ error: error instanceof Error ? error.message : "تعذر التحكم في الاتصال." }, { status: 500 }); }
}
