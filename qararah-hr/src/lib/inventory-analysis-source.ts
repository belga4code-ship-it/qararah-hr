import "server-only";
import { branchConnections } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { listErpSyncFiles, readErpSyncSnapshot } from "./google-drive-erp";
import type { InventoryBranchInput, InventoryRawRow } from "./inventory-analysis";

type Price = { rate: number; unit: string; currency: string; priceList: string; conversionFactor: number | null };
const areaUnit = (unit: string) => /^(متر مربع|متر مربّع|م2|m2|m²|sqm|square meter)$/i.test(unit.trim());

async function sellingPrices(branch: string, asOf: string, stock: InventoryRawRow[]) {
  const settings = await stockRequest(branch, "/api/resource/Selling%20Settings/Selling%20Settings", {}, 20000);
  const priceList = String(settings.data?.selling_price_list || "");
  if (!priceList) throw new Error("قائمة أسعار البيع الافتراضية غير محددة.");
  const all: InventoryRawRow[] = [];
  const pageSize = 500;
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const body = await stockRequest(branch, "/api/resource/Item%20Price", {
      fields: JSON.stringify(["item_code", "price_list", "price_list_rate", "uom", "currency", "valid_from", "valid_upto", "modified", "name"]),
      filters: JSON.stringify([["selling", "=", 1], ["price_list", "=", priceList]]),
      order_by: "modified desc, name desc", limit_page_length: String(pageSize), limit_start: String(offset),
    }, 60000);
    if (!Array.isArray(body.data)) throw new Error("استجابة أسعار البيع غير صالحة.");
    all.push(...body.data);
    if (body.data.length < pageSize) break;
    if (offset + pageSize >= 10000) throw new Error("قائمة الأسعار تتجاوز حد القراءة؛ لا تعرض أسعاراً ناقصة.");
  }
  const stockUnits = new Map(stock.filter(row => row.item_code).map(row => [String(row.item_code), String(row.stock_uom || "")]));
  const prices: Record<string, Price> = {};
  for (const row of all) {
    const code = String(row.item_code || "");
    if (!stockUnits.has(code) || prices[code]?.unit === stockUnits.get(code)) continue;
    if (row.valid_from && String(row.valid_from).slice(0, 10) > asOf) continue;
    if (row.valid_upto && String(row.valid_upto).slice(0, 10) < asOf) continue;
    const rate = Number(row.price_list_rate);
    if (!Number.isFinite(rate) || rate < 0) continue;
    const unit = String(row.uom || stockUnits.get(code));
    if (prices[code] && unit !== stockUnits.get(code)) continue;
    prices[code] = { rate, unit,
      currency: String(row.currency || ""), priceList, conversionFactor: null };
  }
  const detailCandidates = [...stockUnits].filter(([code, unit]) =>
    Boolean(prices[code] && prices[code].unit !== unit) ||
    (!areaUnit(unit) && /قطعة|لوح|piece|slab|nos|متر طولي/i.test(unit)));
  const itemDetails = detailCandidates.slice(0, 250);
  const areas: Record<string, number> = {};
  for (let offset = 0; offset < itemDetails.length; offset += 8) {
    const batch = await Promise.allSettled(itemDetails.slice(offset, offset + 8).map(async ([code, unit]) => {
      const body = await stockRequest(branch, `/api/resource/Item/${encodeURIComponent(code)}`, {}, 30000);
      const uoms = Array.isArray(body.data?.uoms) ? body.data.uoms as InventoryRawRow[] : [];
      return { code, unit, uoms };
    }));
    for (const result of batch) {
      if (result.status !== "fulfilled") continue;
      const { code, uoms } = result.value;
      const selling = prices[code];
      if (selling && selling.unit !== stockUnits.get(code)) {
        const match = uoms.find(row => String(row.uom) === selling.unit);
        const factor = Number(match?.conversion_factor);
        if (factor > 0 && Number.isFinite(factor)) selling.conversionFactor = factor;
      }
      const area = uoms.find(row => areaUnit(String(row.uom || "")));
      const factor = Number(area?.conversion_factor);
      if (factor > 0 && Number.isFinite(factor)) areas[code] = 1 / factor;
    }
  }
  return { prices, areas, priceList, limited: detailCandidates.length > itemDetails.length };
}

async function report(branch: string, reportName: string, company: string, from: string, to: string) {
  const filters = { company, from_date: from, to_date: to,
    ...(reportName === "Stock Balance" ? { include_zero_stock_items: 1 } : {}) };
  const body = await stockRequest(branch, "/api/method/frappe.desk.query_report.run", {
    report_name: reportName, ignore_prepared_report: "1",
    filters: JSON.stringify(filters),
  }, 180000);
  if (!Array.isArray(body.message?.columns) || !Array.isArray(body.message?.result))
    throw new Error(`${reportName}: استجابة ERPNext غير مكتملة.`);
  return body.message.result as InventoryRawRow[];
}

function dateChunks(from: string, to: string, maxDays = 92) {
  const chunks: { from: string; to: string }[] = [];
  for (let start = Date.parse(from); start <= Date.parse(to); start += maxDays * 86400000) {
    const end = Math.min(Date.parse(to), start + (maxDays - 1) * 86400000);
    chunks.push({ from: new Date(start).toISOString().slice(0, 10), to: new Date(end).toISOString().slice(0, 10) });
  }
  return chunks;
}

async function historicalReport(branch: string, name: string, company: string, from: string, to: string) {
  const chunks = dateChunks(from, to, 92);
  if (chunks.length <= 2) return report(branch, name, company, from, to);
  const results: InventoryRawRow[][] = new Array(chunks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, chunks.length) }, async () => {
    while (next < chunks.length) {
      const index = next++;
      results[index] = await report(branch, name, company, chunks[index].from, chunks[index].to);
    }
  }));
  return results.flat();
}

async function ledgerEntries(branch: string, company: string, from: string, to: string) {
  const rows: InventoryRawRow[] = [];
  const pageSize = 1000;
  for (let offset = 0; offset < 100000; offset += pageSize) {
    const body = await stockRequest(branch, "/api/resource/Stock%20Ledger%20Entry", {
      fields: JSON.stringify(["name", "item_code", "warehouse", "actual_qty", "posting_date", "posting_time",
        "voucher_type", "voucher_no", "is_cancelled", "qty_after_transaction"]),
      filters: JSON.stringify([["company", "=", company], ["posting_date", ">=", from],
        ["posting_date", "<=", to], ["is_cancelled", "=", 0]]),
      order_by: "posting_date asc, posting_time asc, name asc",
      limit_page_length: String(pageSize), limit_start: String(offset),
    }, 60000);
    if (!Array.isArray(body.data)) throw new Error("استجابة Stock Ledger Entry غير صالحة.");
    rows.push(...body.data);
    if (body.data.length < pageSize) return rows;
  }
  throw new Error("حركات المخزون تتجاوز حد القراءة؛ لا يُستخدم تقرير ناقص.");
}

function validStock(rows: InventoryRawRow[]) {
  if (!rows.length) throw new Error("تقرير رصيد المخزون فارغ؛ لا يمكن اعتباره نسخة سليمة دون مراجعة.");
  const usable = rows.filter(row => typeof row.item_code === "string" && row.item_code &&
    Number.isFinite(Number(row.bal_qty)) && Number.isFinite(Number(row.bal_val)));
  if (usable.length === 0 || usable.length < rows.filter(row => row.item_code).length)
    throw new Error("تقرير رصيد المخزون يحتوي على صفوف ناقصة.");
  return usable;
}

async function driveStock(branch: string, company: string, from: string, to: string) {
  const allFiles = await listErpSyncFiles();
  const files = allFiles
    .filter(file => file.verified && file.branch === branch && file.dataset === "stock_balance" && file.month <= to.slice(0, 7))
    .sort((a, b) => b.month.localeCompare(a.month) || b.createdTime.localeCompare(a.createdTime));
  for (const file of files) {
    try {
      const snapshot = await readErpSyncSnapshot(file.id);
      if (snapshot.company !== company || snapshot.to > to || !snapshot.data ||
          !Array.isArray((snapshot.data as { result?: unknown }).result)) continue;
      const raw = validStock((snapshot.data as { result: InventoryRawRow[] }).result);
      // A monthly snapshot describes movements in its own month only. Preserve the official closing balance,
      // but never attribute its opening/in/out quantities to a different requested period.
      const exactPeriod = snapshot.from === from && snapshot.to === to;
      const matching = async (dataset: "stock_ledger" | "sales_register") => {
        if (!exactPeriod) return null;
        const candidate = allFiles.filter(item => item.verified && item.branch === branch &&
          item.dataset === dataset && item.month === snapshot.month)
          .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
        for (const file of candidate) {
          try {
            const history = await readErpSyncSnapshot(file.id);
            if (history.company !== company || history.from !== from || history.to !== to) continue;
            const rows = dataset === "stock_ledger" ? history.data :
              (history.data as { result?: unknown }).result;
            if (Array.isArray(rows) && rows.length === history.rowCount) return rows as InventoryRawRow[];
          } catch { /* Try another verified copy. */ }
        }
        return null;
      };
      const [ledger, sales] = await Promise.all([matching("stock_ledger"), matching("sales_register")]);
      return { stock: exactPeriod ? raw : raw.map(row => ({ ...row, opening_qty: null, in_qty: null, out_qty: null })),
        ledger, sales,
        asOf: snapshot.to, fetchedAt: snapshot.fetchedAt,
        note: exactPeriod ? ledger && sales ? "نسخ Google Drive الثلاث متطابقة مع الفترة ومتحقق من سلامتها." :
          "نسخة الرصيد مطابقة للفترة، لكن سجل الحركة أو البيع التفصيلي غير متاح؛ الركود غير مؤكد." :
          `نسخة ${snapshot.from} إلى ${snapshot.to}؛ حركة الفترة المطلوبة غير متاحة، لذلك مؤشرات الركود غير مؤكدة.` };
    } catch { /* Try the next verified snapshot. */ }
  }
  throw new Error("تعذر ERPNext ولا توجد نسخة مخزون سليمة في Google Drive لهذا الفرع.");
}

export async function fetchInventoryBranch(branch: string, from: string, to: string): Promise<InventoryBranchInput> {
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.company || !config.url || !config.key || !config.secret) throw new Error("ربط ERPNext لهذا الفرع غير مهيأ.");
  try {
    const stock = validStock(await report(branch, "Stock Balance", config.company, from, to));
    const [ledger, sales, pricing] = await Promise.allSettled([
      ledgerEntries(branch, config.company, from, to)
        .catch(() => historicalReport(branch, "Stock Ledger", config.company, from, to)),
      historicalReport(branch, "Item-wise Sales Register", config.company, from, to),
      sellingPrices(branch, to, stock),
    ]);
    const notes: string[] = [];
    if (ledger.status === "rejected") notes.push("تعذر قراءة Stock Ledger؛ مدة التوفر غير مؤكدة.");
    if (sales.status === "rejected") notes.push("تعذر قراءة سجل المبيعات التفصيلي؛ تصنيف الركود غير مؤكد.");
    if (pricing.status === "rejected") notes.push("تعذر قراءة أسعار البيع الحالية أو معاملات الوحدات.");
    else if (pricing.value.limited) notes.push("لم تُقرأ معاملات جميع الأصناف؛ بعض مقارنات السعر والمساحة غير متاحة.");
    return { id: branch, name: config.name, stock,
      ledger: ledger.status === "fulfilled" ? ledger.value : null,
      sales: sales.status === "fulfilled" ? sales.value : null,
      prices: pricing.status === "fulfilled" ? pricing.value.prices : {},
      areas: pricing.status === "fulfilled" ? pricing.value.areas : {},
      source: { kind: "live", fetchedAt: new Date().toISOString(), asOf: to, note: notes.join(" ") || undefined } };
  } catch (error) {
    const fallback = await driveStock(branch, config.company, from, to);
    return { id: branch, name: config.name, stock: fallback.stock, ledger: fallback.ledger, sales: fallback.sales,
      source: { kind: "drive", fetchedAt: fallback.fetchedAt, asOf: fallback.asOf,
        note: `${fallback.note} تعذر الاتصال المباشر: ${error instanceof Error ? error.message : "خطأ غير معروف"}` } };
  }
}
