import { canViewQararahReports } from "@/lib/qararah-report-access";
import { buildErpReportSnapshot, checkErpSyncConnection, syncMonthRange } from "@/lib/erp-report-sync";
import { isSyncDataset } from "@/lib/qararah-sync-datasets";
import { driveSyncStatus, listErpSyncFiles, uploadErpSyncSnapshot, verifyErpSyncFile } from "@/lib/google-drive-erp";

export const maxDuration = 180;
const running = new Set<string>();
const headers = { "Cache-Control": "private, no-store" };

function errorResponse(error: unknown, status = 502) {
  const message = error instanceof Error && error.name === "TimeoutError"
    ? "انتهت مهلة الاتصال بأحد الخوادم. حاول مجدداً لهذا النوع فقط."
    : error instanceof Error ? error.message : "تعذرت المزامنة.";
  return Response.json({ error: message }, { status, headers });
}

export async function GET(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const query = new URL(request.url).searchParams;
  const branch = query.get("check");
  try {
    if (branch) return Response.json(await checkErpSyncConnection(branch), { headers });
    const month = query.get("month") || "";
    syncMonthRange(month);
    const status = await driveSyncStatus();
    if (!status.configured) return Response.json({ ...status, files: [] }, { headers });
    return Response.json({ ...status, files: await listErpSyncFiles(month) }, { headers });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: Request) {
  if (!await canViewQararahReports()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  if (request.headers.get("x-qararah-action") !== "erp-sync")
    return Response.json({ error: "طلب المزامنة غير صالح." }, { status: 403, headers });
  let input: { action?: string; branch?: string; month?: string; dataset?: string; fileId?: string };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    input = parsed as typeof input;
  }
  catch { return Response.json({ error: "بيانات الطلب غير صالحة." }, { status: 400, headers }); }
  if (input.action === "verify") {
    try { return Response.json({ verification: await verifyErpSyncFile(input.fileId || "") }, { headers }); }
    catch (error) { return errorResponse(error); }
  }
  const dataset = input.dataset || "";
  if (input.action !== "sync" || !input.branch || !input.month || !isSyncDataset(dataset))
    return Response.json({ error: "اختر الفرع والشهر ونوع البيانات." }, { status: 400, headers });
  try { syncMonthRange(input.month); }
  catch (error) { return errorResponse(error, 400); }
  if (!(await driveSyncStatus()).configured)
    return Response.json({ error: "اربط حساب Google Drive أو أكمل إعداد Shared Drive أولاً." }, { status: 503, headers });
  const key = `${input.branch}:${input.month}:${dataset}`;
  if (running.has(key)) return Response.json({ error: "هذه المزامنة قيد التنفيذ بالفعل." }, { status: 409, headers });
  running.add(key);
  try {
    const snapshot = await buildErpReportSnapshot(input.branch, input.month, dataset);
    const file = await uploadErpSyncSnapshot(snapshot);
    return Response.json({ file }, { status: 201, headers });
  } catch (error) { return errorResponse(error); }
  finally { running.delete(key); }
}
