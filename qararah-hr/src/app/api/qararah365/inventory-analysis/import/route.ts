import { qararahReportUser } from "@/lib/qararah-report-access";
import { branchConnections } from "@/lib/erpnext-sales";
import { buildErpReportSnapshot, syncMonthRange } from "@/lib/erp-report-sync";
import { driveSyncStatus, listErpSyncFiles, readErpSyncSnapshot, uploadErpSyncSnapshot } from "@/lib/google-drive-erp";
import { inventoryMonths } from "@/lib/inventory-months";
import { tripoliDate } from "@/lib/qararah-exchange";

export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store" };
const datasets = ["stock_balance", "stock_ledger", "sales_register"] as const;

function failure(error: unknown) {
  return Response.json({ error: error instanceof Error ? error.message : "تعذر استيراد الشهر." },
    { status: 400, headers });
}

export async function GET(request: Request) {
  if (!await qararahReportUser()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  try {
    const query = new URL(request.url).searchParams;
    const branch = query.get("branch") || "";
    if (!(await branchConnections()).some(item => item.id === branch && item.company && item.key && item.secret))
      throw new Error("الفرع غير مهيأ.");
    const periods = inventoryMonths(query.get("from") || "", query.get("to") || "");
    const drive = await driveSyncStatus();
    if (!drive.configured) return Response.json({ configured: false, months: periods.map(period => ({
      ...period, verified: [], missing: [...datasets] })) }, { headers });
    const files = await listErpSyncFiles();
    return Response.json({ configured: true, months: periods.map(period => {
      const verified = datasets.filter(dataset => files.some(file => file.verified && file.branch === branch &&
        file.month === period.month && file.dataset === dataset));
      return { ...period, verified, missing: datasets.filter(dataset => !verified.includes(dataset)) };
    }) }, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  if (!await qararahReportUser()) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("بيانات الاستيراد غير صالحة.");
    const { branch, month, dataset } = value as Record<string, unknown>;
    if (typeof branch !== "string" || typeof month !== "string") throw new Error("اختر الفرع والشهر.");
    if (dataset !== undefined && (typeof dataset !== "string" ||
        !datasets.some(item => item === dataset))) throw new Error("نوع بيانات الاستيراد غير صالح.");
    const selected = dataset === undefined ? datasets : datasets.filter(item => item === dataset);
    const config = (await branchConnections()).find(item => item.id === branch && item.company && item.key && item.secret);
    if (!config) throw new Error("الفرع غير مهيأ.");
    const range = syncMonthRange(month);
    if (!(await driveSyncStatus()).configured) throw new Error("اربط Google Drive أولاً لحفظ نسخ الأشهر.");
    const files = await listErpSyncFiles(month);
    const results: { dataset: string; status: "existing" | "imported"; rows: number }[] = [];
    for (const dataset of selected) {
      const candidates = files.filter(file => file.verified && file.branch === branch && file.dataset === dataset)
        .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
      let existing = false;
      if (month !== tripoliDate().slice(0, 7)) {
        for (const file of candidates) {
          try {
            const snapshot = await readErpSyncSnapshot(file.id);
            if (snapshot.company === config.company && snapshot.from === range.from && snapshot.to === range.to) {
              results.push({ dataset, status: "existing", rows: snapshot.rowCount }); existing = true; break;
            }
          } catch { /* Import a fresh verified snapshot. */ }
        }
      }
      if (existing) continue;
      const snapshot = await buildErpReportSnapshot(branch, month, dataset);
      const file = await uploadErpSyncSnapshot(snapshot);
      results.push({ dataset, status: "imported", rows: file.rowCount });
    }
    return Response.json({ month, results, complete: results.length === selected.length }, { headers });
  } catch (error) { return failure(error); }
}
