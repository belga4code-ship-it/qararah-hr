import { qararahReportReader, qararahReportUser } from "@/lib/qararah-report-access";
import { branchConnections, isSalesBranch } from "@/lib/erpnext-sales";
import { analyzeInventory, type InventoryAnalysis, type InventoryAnalysisOptions,
  type InventoryItemSetting } from "@/lib/inventory-analysis";
import { fetchInventoryBranch } from "@/lib/inventory-analysis-source";

export const maxDuration = 300;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const todayInTripoli = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
const validDate = (value: unknown): value is string => typeof value === "string" &&
  /^20\d{2}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const finite = (value: unknown, min: number, max: number) => typeof value === "number" &&
  Number.isFinite(value) && value >= min && value <= max;
const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function parseRequest(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("إعدادات التقرير غير صالحة.");
  const body = value as Record<string, unknown>;
  const sourceMode: "auto" | "live" | "drive" | null =
    body.sourceMode === undefined || body.sourceMode === "auto" ? "auto" :
      body.sourceMode === "live" || body.sourceMode === "drive" ? body.sourceMode : null;
  if (!sourceMode) throw new Error("مصدر البيانات غير صالح.");
  const branches = body.branches;
  if (!Array.isArray(branches) || branches.length < 1 || branches.length > 9 ||
      !branches.every(branch => typeof branch === "string" && isSalesBranch(branch)) ||
      new Set(branches).size !== branches.length) throw new Error("اختر فرعاً واحداً أو الفروع المهيأة.");
  if (!validDate(body.from) || !validDate(body.to) || body.from > body.to ||
      (Date.parse(body.to) - Date.parse(body.from)) / 86400000 > 732 || body.to > todayInTripoli())
    throw new Error("اختر فترة صحيحة لا تتجاوز سنتين ولا تنتهي في المستقبل.");
  if (!finite(body.oldDollar, 0.000001, 1000) || !finite(body.currentDollar, 0.000001, 1000) ||
      !finite(body.loadingPercent, 0, 500) || !finite(body.slowPercent, 0, 100) ||
      !finite(body.targetCoverageMonths, 0.1, 24)) throw new Error("قيم التحليل غير صالحة.");
  return { branches: branches as string[], sourceMode, options: { from: body.from, to: body.to,
    oldDollar: body.oldDollar, currentDollar: body.currentDollar,
    loadingPercent: body.loadingPercent, slowPercent: body.slowPercent,
    targetCoverageMonths: body.targetCoverageMonths } as InventoryAnalysisOptions };
}

export async function GET(request: Request) {
  const access = await qararahReportReader();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const id = new URL(request.url).searchParams.get("id");
  if (id && !uuid(id)) return Response.json({ error: "معرّف التقرير غير صالح." }, { status: 400, headers });
  if (id) {
    const { data, error } = await access.supabase.from("qararah365_inventory_reports")
      .select("id,created_at,created_by,branch_ids,period_from,period_to,status,report,approved_at,approved_by")
      .eq("id", id).maybeSingle();
    return error ? Response.json({ error: "تعذر قراءة التقرير المحفوظ." }, { status: 503, headers }) :
      data ? Response.json(data, { headers }) : Response.json({ error: "التقرير غير موجود." }, { status: 404, headers });
  }
  const { data, error } = await access.supabase.from("qararah365_inventory_reports")
    .select("id,created_at,branch_ids,period_from,period_to,status,approved_at")
    .order("created_at", { ascending: false }).limit(30);
  return error ? Response.json({ error: "تعذر قراءة التقارير المحفوظة. تحقق من تحديث قاعدة البيانات." }, { status: 503, headers }) :
    Response.json({ rows: data }, { headers });
}

export async function POST(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  try {
    const { branches, options, sourceMode } = parseRequest(await request.json());
    const configured = await branchConnections();
    if (branches.some(id => !configured.some(branch => branch.id === id && branch.company && branch.url && branch.key && branch.secret)))
      return Response.json({ error: "أحد الفروع المحددة غير مهيأ في ERPNext." }, { status: 400, headers });
    const { data: settings, error: settingsError } = await access.supabase.from("qararah365_inventory_item_settings")
      .select("branch_id,item_code,origin,dollar_share,purchase_month").in("branch_id", branches);
    if (settingsError) throw new Error("تعذر قراءة إعدادات منشأ الأصناف؛ تحقق من تحديث قاعدة البيانات.");
    const { data: rates, error: ratesError } = await access.supabase.from("qararah365_inventory_fx_rates")
      .select("month,lyd_per_usd").limit(120);
    if (ratesError) throw new Error("تعذر قراءة أسعار الدولار الشهرية؛ تحقق من تحديث قاعدة البيانات.");
    options.monthlyDollar = Object.fromEntries((rates ?? []).map(rate =>
      [rate.month, Number(rate.lyd_per_usd)]));
    const byBranch = new Map<string, Record<string, InventoryItemSetting>>();
    for (const row of settings ?? []) {
      const items = byBranch.get(row.branch_id) ?? {};
      items[row.item_code] = { origin: row.origin, dollarShare: Number(row.dollar_share),
        purchaseMonth: row.purchase_month };
      byBranch.set(row.branch_id, items);
    }
    const loaded = await Promise.allSettled(branches.map(branch =>
      fetchInventoryBranch(branch, options.from, options.to, sourceMode)));
    const errors: NonNullable<InventoryAnalysis["errors"]> = [];
    const inputs = loaded.flatMap((result, index) => {
      if (result.status === "rejected") {
        errors.push({ branchId: branches[index], message: result.reason instanceof Error ? result.reason.message : "تعذر قراءة الفرع." });
        return [];
      }
      return [{ ...result.value, settings: byBranch.get(result.value.id) ?? {} }];
    });
    if (!inputs.length) return Response.json({ error: errors.map(error => `${error.branchId}: ${error.message}`).join(" ") },
      { status: 502, headers });
    const analysis = analyzeInventory(inputs, options);
    if (errors.length) { analysis.errors = errors; analysis.summary.partial = true; }
    const { data: saved, error: saveError } = await access.supabase.from("qararah365_inventory_reports")
      .insert({ created_by: access.user.id, branch_ids: branches, period_from: options.from,
        period_to: options.to, report: analysis, status: "draft" }).select("id").single();
    if (saveError || !saved) throw new Error("تعذر حفظ التقرير في قاعدة البيانات.");
    return Response.json({ id: saved.id, status: "draft", report: analysis }, { headers });
  } catch (error) {
    console.error("Inventory analysis failed:", error instanceof Error ? error.message : "unknown");
    return Response.json({ error: error instanceof Error ? error.message : "تعذر إنشاء التقرير." },
      { status: 400, headers });
  }
}

export async function PATCH(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  const body: unknown = await request.json().catch(() => null);
  const id = body && typeof body === "object" && "id" in body ? body.id : null;
  if (!uuid(id)) return Response.json({ error: "معرّف التقرير غير صالح." }, { status: 400, headers });
  const { data: current, error } = await access.supabase.from("qararah365_inventory_reports")
    .select("status,report").eq("id", id).maybeSingle();
  if (error || !current) return Response.json({ error: "التقرير غير موجود." }, { status: 404, headers });
  if (current.status !== "draft" || (current.report as InventoryAnalysis).summary?.partial)
    return Response.json({ error: "لا يمكن اعتماد تقرير جزئي أو تقرير سبق اعتماده." }, { status: 409, headers });
  const { data, error: updateError } = await access.supabase.from("qararah365_inventory_reports")
    .update({ status: "approved", approved_at: new Date().toISOString(), approved_by: access.user.id })
    .eq("id", id).eq("status", "draft").select("id,approved_at").maybeSingle();
  if (updateError || !data) return Response.json({ error: "تعذر اعتماد التقرير." }, { status: 409, headers });
  return Response.json(data, { headers });
}
