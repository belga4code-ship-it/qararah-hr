import { canViewQararahReports } from "@/lib/qararah-report-access";
import { renderManagementPdf } from "@/lib/management-pdf";
import type { ManagementPdfPayload } from "@/lib/management-pdf-types";

export const maxDuration = 180;
const maxRequestBytes = 5 * 1024 * 1024;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

function shortText(value: unknown, limit = 300): value is string {
  return typeof value === "string" && value.length <= limit;
}

function validPayload(value: unknown): value is ManagementPdfPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const date = (input: unknown) => shortText(input, 30) && /^\d{4}-\d{2}-\d{2}$/.test(input);
  if (data.mode !== "summary" && data.mode !== "full") return false;
  if (!shortText(data.branch, 100) || !date(data.from) || !date(data.to) ||
      !shortText(data.generatedAt, 40) || !Number.isFinite(Date.parse(data.generatedAt))) return false;
  if (!data.reconciliation || typeof data.reconciliation !== "object" || Array.isArray(data.reconciliation) ||
      !["match", "difference", "unavailable"].includes(String((data.reconciliation as Record<string, unknown>).status)) ||
      !((data.reconciliation as Record<string, unknown>).checkedAt === null ||
        shortText((data.reconciliation as Record<string, unknown>).checkedAt, 40))) return false;
  if (!Array.isArray(data.sections) || data.sections.length !== 7 || !Array.isArray(data.kpis) ||
      !Array.isArray(data.points) || !Array.isArray(data.tables) || data.kpis.length > 20 ||
      data.points.length > 40 || data.tables.length > 8) return false;
  if (!data.sections.every((section: unknown) => {
    if (!section || typeof section !== "object" || Array.isArray(section)) return false;
    const item = section as Record<string, unknown>;
    return shortText(item.key, 30) && shortText(item.label, 60) &&
      ["ready", "failed", "waiting"].includes(String(item.status)) &&
      ["live", "cache", "stale", "drive", null].includes(item.source as string | null) &&
      (item.updatedAt === null || shortText(item.updatedAt, 40)) &&
      (item.coverage === undefined || item.coverage === null ||
        (typeof item.coverage === "object" && !Array.isArray(item.coverage) &&
          date((item.coverage as Record<string, unknown>).from) && date((item.coverage as Record<string, unknown>).to))) &&
      (item.error === null || shortText(item.error, 250));
  })) return false;
  if (!data.kpis.every((item: unknown) => item && typeof item === "object" &&
      shortText((item as Record<string, unknown>).label, 80) &&
      shortText((item as Record<string, unknown>).value, 80) &&
      shortText((item as Record<string, unknown>).unit, 80))) return false;
  if (!data.points.every((point: unknown) => shortText(point, 500))) return false;
  let totalRows = 0;
  for (const table of data.tables) {
    if (!table || typeof table !== "object" || !shortText(table.title, 100) ||
        !Array.isArray(table.headers) || !Array.isArray(table.rows) ||
        table.headers.length < 2 || table.headers.length > 6 ||
        !table.headers.every((cell: unknown) => shortText(cell, 80))) return false;
    totalRows += table.rows.length;
    if (totalRows > 3000 || !table.rows.every((row: unknown) => Array.isArray(row) &&
        row.length === table.headers.length && row.every((cell: unknown) => shortText(cell, 300)))) return false;
  }
  return true;
}

export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  if (request.headers.get("x-qararah-action") !== "management-pdf")
    return Response.json({ error: "طلب التصدير غير صالح." }, { status: 403, headers });
  if (Number(request.headers.get("content-length")) > maxRequestBytes)
    return Response.json({ error: "حجم التقرير كبير للتصدير. اختر فترة أقصر." }, { status: 413, headers });
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw, "utf8") > maxRequestBytes) throw new Error("حجم التقرير كبير للتصدير. اختر فترة أقصر.");
    const parsed: unknown = JSON.parse(raw);
    if (!validPayload(parsed)) return Response.json({ error: "بيانات التقرير غير صالحة للتصدير." }, { status: 400, headers });
    const pdf = await renderManagementPdf(parsed);
    const filename = `qararah-manager-${parsed.from}-${parsed.to}-${parsed.mode}.pdf`;
    return new Response(new Uint8Array(pdf), { headers: { ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`, "Content-Length": String(pdf.length) } });
  } catch (error) {
    const tooLarge = error instanceof Error && error.message.startsWith("حجم التقرير");
    return Response.json({ error: tooLarge ? error.message : "تعذر إنشاء PDF. حاول مجدداً أو اختر فترة أقصر." },
      { status: tooLarge ? 413 : 500, headers });
  }
}
