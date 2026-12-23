import { canViewQararahReports } from "@/lib/qararah-report-access";
import { uploadBotCatalog } from "@/lib/whatsapp-catalog-drive";
export const maxDuration = 300;
export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({error: "غير مصرح."}, {status: 403});
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin) return Response.json({error: "مصدر الطلب غير صالح."}, {status: 403});
  try {
    if (Number(request.headers.get("content-length")) > 21 * 1024 * 1024) throw new Error("حجم الملف كبير.");
    const data = await request.formData(), file = data.get("file");
    if (!(file instanceof File) || file.size > 20 * 1024 * 1024) throw new Error("الملف غير صالح.");
    return Response.json(await uploadBotCatalog(file.name, new Uint8Array(await file.arrayBuffer())));
  } catch (error) { return Response.json({error: error instanceof Error ? error.message : "تعذر رفع الكتالوج."}, {status: 400}); }
}
