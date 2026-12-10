import { NextResponse } from "next/server";
import { canManageSalesDrive } from "@/lib/sales-drive-access";
import { listSalesDriveFiles, uploadSalesDriveFile, type SalesDriveKind } from "@/lib/google-drive-sales";

export async function GET(request: Request) {
  if (!await canManageSalesDrive()) return NextResponse.json({ error: "غير مصرح بعرض ملفات مبيعات ERPNext." }, { status: 403 });
  const month = new URL(request.url).searchParams.get("month") ?? "";
  try {
    const files = await listSalesDriveFiles(month);
    return NextResponse.json({ files }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر الاتصال بمجلد Drive.";
    const status = message.includes("not configured") ? 503 : 502;
    return NextResponse.json({ error: status === 503 ? "لم يكتمل إعداد مجلد Google Drive بعد." : "تعذر قراءة مجلد Google Drive. راجع إعدادات الخدمة وصلاحية المجلد." }, { status });
  }
}

export async function POST(request: Request) {
  if (!await canManageSalesDrive()) return NextResponse.json({ error: "غير مصرح برفع ملفات مبيعات ERPNext." }, { status: 403 });
  try {
    const form = await request.formData();
    const file = form.get("file");
    const month = String(form.get("month") ?? "");
    const kind = String(form.get("kind") ?? "") as SalesDriveKind;
    if (!(file instanceof File)) return NextResponse.json({ error: "اختر ملف Excel أولًا." }, { status: 400 });
    const created = await uploadSalesDriveFile(file, month, kind);
    return NextResponse.json({ file: created }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "تعذر رفع الملف إلى Drive.";
    const status = message.includes("not configured") ? 503 : 400;
    return NextResponse.json({ error: status === 503 ? "لم يكتمل إعداد Google Drive بعد." : message }, { status });
  }
}
