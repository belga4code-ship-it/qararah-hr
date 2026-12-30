import { qararahReportReader } from "@/lib/qararah-report-access";
import { makePdf } from "@/app/qararah365/command/Pdf";
import type { Sheet } from "@/app/qararah365/command/export";

const limit = 256 * 1024;
const short = (v: unknown) => typeof v === "string" && v.length <= 300;
function valid(sheets: Sheet[]) {
  if (!Array.isArray(sheets) || !sheets.length || sheets.length > 10) return false;
  let total = 0;
  return sheets.every(
    (t) =>
      t &&
      short(t.name) &&
      Array.isArray(t.headers) &&
      t.headers.length >= 1 &&
      t.headers.length <= 13 &&
      t.headers.every(short) &&
      Array.isArray(t.rows) &&
      (total += t.rows.length) <= 500 &&
      t.rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === t.headers.length &&
          row.every((c) => c === null || short(c) || Number.isFinite(c)),
      ),
  );
}
export async function POST(request: Request) {
  if (!(await qararahReportReader())) return new Response(null, { status: 403 });
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return new Response(null, { status: 415 });
  if (Number(request.headers.get("content-length")) > limit) return new Response(null, { status: 413 });
  const body = await request.text();
  if (body.length > limit) return new Response(null, { status: 413 });
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!short(payload?.heading) || !short(payload?.dates) || !valid(payload?.sheets))
    return new Response(null, { status: 400 });
  const buffer = await makePdf(payload.heading, payload.dates, payload.sheets);
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Cache-Control": "private, no-store",
      "Content-Disposition": "attachment; filename=Qararah-365.pdf",
    },
  });
}
