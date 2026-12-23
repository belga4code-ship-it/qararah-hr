import { canViewQararahReports } from "@/lib/qararah-report-access";
import { uploadBotCatalog } from "@/lib/whatsapp-catalog-drive";
export const maxDuration = 300;
export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({error: "غير مصرح."}, {status: 403});
  const origin = request.headers.get("origin");
  let sameOrigin = false;
  try {
    const supplied = new URL(origin || "");
    const forwardedHost = request.headers.get("x-forwarded-host") || request.headers.get("host");
    sameOrigin = Boolean(forwardedHost && supplied.host === forwardedHost && (supplied.protocol === "https:" ||
      (supplied.protocol === "http:" && ["localhost", "127.0.0.1"].includes(supplied.hostname))));
  } catch { /* Invalid or missing Origin. */ }
  if (!sameOrigin) return Response.json({error: "مصدر الطلب غير صالح."}, {status: 403});
  try {
    if (Number(request.headers.get("content-length")) > 21 * 1024 * 1024) throw new Error("حجم الملف كبير.");
    const data = await request.formData(), file = data.get("file");
    if (!(file instanceof File) || file.size > 20 * 1024 * 1024) throw new Error("الملف غير صالح.");
    return Response.json(await uploadBotCatalog(file.name, new Uint8Array(await file.arrayBuffer())));
  } catch (error) { return Response.json({error: error instanceof Error ? error.message : "تعذر رفع الكتالوج."}, {status: 400}); }
}
