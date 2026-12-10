import { NextResponse } from "next/server";
import { canManageSalesDrive } from "@/lib/sales-drive-access";
import { downloadSalesDriveFile } from "@/lib/google-drive-sales";

export async function GET(_request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  if (!await canManageSalesDrive()) return NextResponse.json({ error: "غير مصرح بقراءة ملفات مبيعات ERPNext." }, { status: 403 });
  try {
    const { fileId } = await params;
    const file = await downloadSalesDriveFile(fileId);
    return new Response(new Uint8Array(file.body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "تعذر تحميل ملف Excel من مجلد Drive." }, { status: 404 });
  }
}
