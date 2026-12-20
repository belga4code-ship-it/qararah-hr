import "server-only";
import { branchConnections } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { listErpSyncFiles, readErpSyncSnapshot } from "./google-drive-erp";
import { combineMonthlyInventory, inventoryMonths, type MonthlyInventorySnapshot } from "./inventory-months";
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
  const months = inventoryMonths(from, to);
  const complete: MonthlyInventorySnapshot[] = [];
  const missing: string[] = [];
  for (const period of months) {
    const required = ["stock_balance", "stock_ledger", "sales_register"] as const;
    const absent = required.filter(dataset => !allFiles.some(file => file.verified && file.branch === branch &&
      file.month === period.month && file.dataset === dataset));
    if (absent.length) {
      const names: Record<(typeof required)[number], string> = {
        stock_balance: "الرصيد", stock_ledger: "الحركات", sales_register: "المبيعات",
      };
      missing.push(`${period.month}: ${absent.map(dataset => names[dataset]).join("، ")}`);
      continue;
    }
    const read = async (dataset: "stock_balance" | "stock_ledger" | "sales_register") => {
      const candidates = allFiles.filter(file => file.verified && file.branch === branch &&
        file.month === period.month && file.dataset === dataset)
        .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
      for (const file of candidates) {
        try {
          const snapshot = await readErpSyncSnapshot(file.id);
          if (snapshot.company !== company || snapshot.from !== period.from || snapshot.to !== period.to) continue;
          const rows = dataset === "stock_ledger" ? snapshot.data :
            (snapshot.data as { result?: unknown })?.result;
          if (!Array.isArray(rows) || rows.length !== snapshot.rowCount) continue;
          if (dataset === "stock_balance") validStock(rows as InventoryRawRow[]);
          return { rows: rows as InventoryRawRow[], fetchedAt: snapshot.fetchedAt };
        } catch { /* Try another verified copy. */ }
      }
      return null;
    };
    const [stock, ledger, sales] = await Promise.all([read("stock_balance"), read("stock_ledger"), read("sales_register")]);
    if (!stock || !ledger || !sales) {
      missing.push(`${period.month}: ${[!stock && "الرصيد", !ledger && "الحركات", !sales && "المبيعات"].filter(Boolean).join("، ")}`);
      continue;
    }
    complete.push({ ...period, stock: stock.rows, ledger: ledger.rows, sales: sales.rows,
      fetchedAt: stock.fetchedAt });
  }
  if (complete.length === months.length) {
    try {
      const combined = combineMonthlyInventory(complete, from, to);
      return { ...combined, asOf: to, fetchedAt: complete.at(-1)!.fetchedAt,
        coverage: { totalMonths: months.length, completeMonths: months.length, missing: [],
          continuityProblems: combined.problems },
        note: combined.problems.length ? `نسخ الأشهر موجودة، لكن ظهرت ${combined.problems.length} فروقات رصيد بين الأشهر.` :
          `نسخ Google Drive مكتملة ومتحقق منها: ${months.length} شهر.` };
    } catch (error) {
      missing.push(`فشل تجميع الأشهر: ${error instanceof Error ? error.message : "بيانات غير صالحة"}`);
    }
  }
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
      return { stock: raw.map(row => ({ ...row, opening_qty: null, in_qty: null, out_qty: null })),
        ledger: null, sales: null,
        asOf: snapshot.to, fetchedAt: snapshot.fetchedAt,
        coverage: { totalMonths: months.length, completeMonths: complete.length, missing,
          continuityProblems: [] },
        note: `نسخة الرصيد حتى ${snapshot.to}؛ ${complete.length}/${months.length} شهر مكتمل، وحركة الفترة غير مؤكدة.` };
    } catch { /* Try the next verified snapshot. */ }
  }
  throw new Error("تعذر ERPNext ولا توجد نسخة مخزون سليمة في Google Drive لهذا الفرع.");
}

export async function fetchInventoryBranch(branch: string, from: string, to: string,
  mode: "auto" | "live" | "drive" = "auto", includePricing = true): Promise<InventoryBranchInput> {
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.company || !config.url || !config.key || !config.secret) throw new Error("ربط ERPNext لهذا الفرع غير مهيأ.");
  let cached: Awaited<ReturnType<typeof driveStock>> | null = null;
  if (mode === "auto") {
    try {
      cached = await driveStock(branch, config.company, from, to);
      if (cached.ledger && cached.sales && cached.coverage.completeMonths === cached.coverage.totalMonths &&
          cached.coverage.continuityProblems.length === 0) {
        const pricing = includePricing ? await sellingPrices(branch, to, cached.stock).catch(() => null) : null;
        return { id: branch, name: config.name, stock: cached.stock, ledger: cached.ledger, sales: cached.sales,
          prices: pricing?.prices ?? {}, areas: pricing?.areas ?? {},
          source: { kind: "drive", fetchedAt: cached.fetchedAt, asOf: cached.asOf,
            coverage: cached.coverage,
            note: `${cached.note} استُخدمت الأشهر المحفوظة بدل إعادة جلب الحركات والمبيعات.` +
              (pricing ? " أسعار البيع الحالية من ERPNext." : includePricing ? " أسعار البيع الحالية غير متاحة." : "") } };
      }
    } catch { /* Missing or incomplete snapshots fall through to ERPNext. */ }
  }
  try {
    if (mode === "drive") throw new Error("تم اختيار نسخ Google Drive المحفوظة.");
    const stock = validStock(await report(branch, "Stock Balance", config.company, from, to));
    const [ledger, sales, pricing] = await Promise.allSettled([
      ledgerEntries(branch, config.company, from, to)
        .catch(() => historicalReport(branch, "Stock Ledger", config.company, from, to)),
      historicalReport(branch, "Item-wise Sales Register", config.company, from, to),
      includePricing ? sellingPrices(branch, to, stock) :
        Promise.resolve({ prices: {}, areas: {}, priceList: "", limited: false }),
    ]);
    if (ledger.status === "rejected" || sales.status === "rejected") {
      try {
        const backup = await driveStock(branch, config.company, from, to);
        if (backup.ledger && backup.sales && backup.coverage.completeMonths === backup.coverage.totalMonths &&
            backup.coverage.continuityProblems.length === 0)
          return { id: branch, name: config.name, stock: backup.stock, ledger: backup.ledger, sales: backup.sales,
            prices: pricing.status === "fulfilled" ? pricing.value.prices : {},
            areas: pricing.status === "fulfilled" ? pricing.value.areas : {},
            source: { kind: "drive", fetchedAt: backup.fetchedAt, asOf: backup.asOf,
              coverage: backup.coverage,
              note: `${backup.note} قراءة حركة أو مبيعات ERPNext المباشرة لم تكتمل.` } };
      } catch { /* Keep the live official balance with an explicit partial-history warning. */ }
    }
    const notes: string[] = [];
    if (ledger.status === "rejected") notes.push("تعذر قراءة Stock Ledger؛ مدة التوفر غير مؤكدة.");
    if (sales.status === "rejected") notes.push("تعذر قراءة سجل المبيعات التفصيلي؛ تصنيف الركود غير مؤكد.");
    if (includePricing && pricing.status === "rejected") notes.push("تعذر قراءة أسعار البيع الحالية أو معاملات الوحدات.");
    else if (pricing.status === "fulfilled" && pricing.value.limited)
      notes.push("لم تُقرأ معاملات جميع الأصناف؛ بعض مقارنات السعر والمساحة غير متاحة.");
    return { id: branch, name: config.name, stock,
      ledger: ledger.status === "fulfilled" ? ledger.value : null,
      sales: sales.status === "fulfilled" ? sales.value : null,
      prices: pricing.status === "fulfilled" ? pricing.value.prices : {},
      areas: pricing.status === "fulfilled" ? pricing.value.areas : {},
      source: { kind: "live", fetchedAt: new Date().toISOString(), asOf: to, note: notes.join(" ") || undefined } };
  } catch (error) {
    const fallback = cached ?? await driveStock(branch, config.company, from, to);
    return { id: branch, name: config.name, stock: fallback.stock, ledger: fallback.ledger, sales: fallback.sales,
      source: { kind: "drive", fetchedAt: fallback.fetchedAt, asOf: fallback.asOf,
        coverage: fallback.coverage,
        note: mode === "drive" ? fallback.note :
          `${fallback.note} تعذر الاتصال المباشر: ${error instanceof Error ? error.message : "خطأ غير معروف"}` } };
  }
}
