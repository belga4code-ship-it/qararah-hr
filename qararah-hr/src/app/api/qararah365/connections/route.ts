import { canViewQararahReports } from "@/lib/qararah-report-access";
import { saveBranchConnection } from "@/lib/erpnext-sales";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function PUT(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  if (request.headers.get("x-qararah-action") !== "erp-connection-save" ||
      request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "طلب حفظ الاتصال غير صالح." }, { status: 403, headers });
  if (Number(request.headers.get("content-length")) > 2000)
    return Response.json({ error: "بيانات الاتصال أطول من المسموح." }, { status: 413, headers });
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > 2000) return Response.json({ error: "بيانات الاتصال أطول من المسموح." }, { status: 413, headers });
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("بيانات الاتصال غير صالحة.");
    const input = value as Record<string, unknown>;
    if (typeof input.branch !== "string" || typeof input.url !== "string" || typeof input.company !== "string" ||
        typeof input.apiKey !== "string" || typeof input.apiSecret !== "string" ||
        input.url.length > 300 || input.company.length > 180 || input.apiKey.length > 256 || input.apiSecret.length > 256)
      throw new Error("بيانات الاتصال غير صالحة.");
    const connections = await saveBranchConnection({ branch: input.branch, url: input.url,
      company: input.company, apiKey: input.apiKey, apiSecret: input.apiSecret });
    return Response.json({ connections }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "تعذر حفظ الاتصال." }, { status: 400, headers });
  }
}
