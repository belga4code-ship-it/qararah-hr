import ExcelJS from "exceljs";
import { qararahReportUser } from "@/lib/qararah-report-access";
import { salesConnections } from "@/lib/erpnext-sales";
import { analyzeInventory, type InventoryAnalysisOptions, type InventoryRawRow } from "@/lib/inventory-analysis";

export const maxDuration = 120;
const headers = { "Cache-Control": "private, no-store" };
const map: Record<string, string[]> = {
  item_code: ["itemcode", "كودالصنف", "رمزالصنف"], item_name: ["itemname", "اسمالصنف"],
  item_group: ["itemgroup", "مجموعةالصنف"], warehouse: ["warehouse", "المستودع", "المخزن"],
  stock_uom: ["stockuom", "وحدةالمخزون", "وحدةالقياس", "الوحدة"],
  opening_qty: ["openingqty", "الرصيدالافتتاحي", "كميةالافتتاح"],
  in_qty: ["inqty", "الكميةالداخلة", "الداخل"], out_qty: ["outqty", "الكميةالخارجة", "الخارج"],
  bal_qty: ["balqty", "balanceqty", "الرصيدالحالي", "كميةالرصيد"],
  bal_val: ["balval", "balancevalue", "قيمةالرصيدالحالي", "قيمةالرصيد"],
};
const normalized = (value: unknown) => String(value ?? "").toLowerCase().replace(/[\s_.,:()\-]/g, "");
function cell(value: ExcelJS.CellValue): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  if (value && typeof value === "object" && "result" in value) return cell(value.result as ExcelJS.CellValue);
  if (value && typeof value === "object" && "text" in value) return String(value.text);
  return null;
}

export async function POST(request: Request) {
  const access = await qararahReportUser();
  if (!access) return Response.json({ error: "غير مصرح." }, { status: 403, headers });
  try {
    const form = await request.formData();
    const file = form.get("file");
    const branch = String(form.get("branch") || "");
    const from = String(form.get("from") || "");
    const to = String(form.get("to") || "");
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".xlsx") || file.size > 10 * 1024 * 1024 || file.size === 0)
      throw new Error("اختر ملف Excel بصيغة xlsx لا يتجاوز 10 ميغابايت.");
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(from) || !/^20\d{2}-\d{2}-\d{2}$/.test(to) || from > to ||
        !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) ||
        (Date.parse(to) - Date.parse(from)) / 86400000 > 732) throw new Error("الفترة غير صالحة.");
    const config = (await salesConnections()).find(item => item.id === branch && item.configured);
    if (!config) throw new Error("الفرع غير صالح أو غير مهيأ.");
    const rate = (name: string, min: number, max: number) => {
      const raw = form.get(name);
      if (raw === null || String(raw).trim() === "") throw new Error(`قيمة ${name} غير متاحة.`);
      const value = Number(raw);
      if (!Number.isFinite(value) || value < min || value > max) throw new Error(`قيمة ${name} غير صالحة.`);
      return value;
    };
    const options: InventoryAnalysisOptions = { from, to, oldDollar: rate("oldDollar", 0.000001, 1000),
      currentDollar: rate("currentDollar", 0.000001, 1000),
      loadingPercent: rate("loadingPercent", 0, 500), slowPercent: rate("slowPercent", 0, 100),
      targetCoverageMonths: rate("targetCoverageMonths", 0.1, 24) };
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(await file.arrayBuffer()) as unknown as Parameters<typeof book.xlsx.load>[0]);
    const sheet = book.worksheets[0];
    if (!sheet) throw new Error("ملف Excel لا يحتوي على ورقة بيانات.");
    let headerRow = 0;
    const columns: Record<string, number> = {};
    for (let rowIndex = 1; rowIndex <= Math.min(12, sheet.rowCount); rowIndex++) {
      const row = sheet.getRow(rowIndex);
      const found: Record<string, number> = {};
      row.eachCell((value, index) => {
        const label = normalized(cell(value.value));
        for (const [field, names] of Object.entries(map)) if (names.includes(label)) found[field] = index;
      });
      if (found.item_code && found.bal_qty && found.bal_val) { Object.assign(columns, found); headerRow = rowIndex; break; }
    }
    if (!headerRow || !columns.stock_uom) throw new Error("لم يُعثر على كود الصنف ووحدة المخزون والرصيد والقيمة في رؤوس الأعمدة.");
    if (sheet.rowCount - headerRow > 10000) throw new Error("الملف كبير جداً؛ الحد 10 آلاف صف.");
    const rows: InventoryRawRow[] = [];
    for (let rowIndex = headerRow + 1; rowIndex <= sheet.rowCount; rowIndex++) {
      const row = sheet.getRow(rowIndex);
      const source: InventoryRawRow = {};
      for (const [field, index] of Object.entries(columns)) source[field] = cell(row.getCell(index).value);
      if (!String(source.item_code ?? "").trim()) continue;
      if (!Number.isFinite(Number(source.bal_qty)) || !Number.isFinite(Number(source.bal_val)))
        throw new Error(`صف ${rowIndex}: كمية أو قيمة الرصيد غير صالحة.`);
      rows.push(source);
    }
    if (!rows.length) throw new Error("لا توجد أصناف صالحة في الملف.");
    const [{ data: settings, error: settingsError }, { data: rates, error: ratesError }] = await Promise.all([
      access.supabase.from("qararah365_inventory_item_settings")
        .select("item_code,origin,dollar_share,purchase_month").eq("branch_id", branch),
      access.supabase.from("qararah365_inventory_fx_rates").select("month,lyd_per_usd").limit(120),
    ]);
    if (settingsError || ratesError) throw new Error("تعذر قراءة إعدادات الأصناف أو الدولار الشهري.");
    options.monthlyDollar = Object.fromEntries((rates ?? []).map(rate => [rate.month, Number(rate.lyd_per_usd)]));
    const itemSettings = Object.fromEntries((settings ?? []).map(item => [item.item_code,
      { origin: item.origin, dollarShare: Number(item.dollar_share), purchaseMonth: item.purchase_month }]));
    const analysis = analyzeInventory([{ id: branch, name: config.name, stock: rows, ledger: null, sales: null,
      settings: itemSettings,
      source: { kind: "upload", fetchedAt: new Date().toISOString(), asOf: to,
        note: `استيراد يدوي من ${file.name}. تاريخ رصيد الملف يحتاج تأكيداً؛ لا توجد حركة أو مبيعات موثقة.` } }], options);
    analysis.summary.partial = true;
    const { data: saved, error } = await access.supabase.from("qararah365_inventory_reports")
      .insert({ created_by: access.user.id, branch_ids: [branch], period_from: from, period_to: to,
        report: analysis, status: "draft" }).select("id").single();
    if (error || !saved) throw new Error("تعذر حفظ التقرير المستورد.");
    return Response.json({ id: saved.id, status: "draft", report: analysis }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "تعذر استيراد Excel." }, { status: 400, headers });
  }
}
