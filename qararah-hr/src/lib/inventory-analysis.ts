export type InventoryRawRow = Record<string, unknown>;
export type ItemOrigin = "imported" | "local" | "unknown";
export type InventoryItemSetting = { origin: ItemOrigin; dollarShare: number; purchaseMonth?: string | null };
export type InventoryAnalysisOptions = {
  from: string; to: string; oldDollar: number; currentDollar: number;
  loadingPercent: number; slowPercent: number; targetCoverageMonths: number;
  monthlyDollar?: Record<string, number>;
};
export type InventorySource = { kind: "live" | "drive" | "upload"; fetchedAt: string; asOf: string; note?: string;
  coverage?: { totalMonths: number; completeMonths: number; missing: string[]; continuityProblems: string[] } };
export type InventoryBranchInput = {
  id: string; name: string; stock: InventoryRawRow[]; ledger: InventoryRawRow[] | null;
  sales: InventoryRawRow[] | null; source: InventorySource;
  settings?: Record<string, InventoryItemSetting>;
  prices?: Record<string, { rate: number; unit: string; currency: string; priceList: string; conversionFactor: number | null }>;
  areas?: Record<string, number>;
};
export type InventoryStatus = "severe" | "stagnant" | "no_sale" | "slow" | "recent" | "active" | "unconfirmed" | "none";
export type InventoryItemResult = {
  branchId: string; branch: string; code: string; name: string; group: string; unit: string;
  warehouses: string[]; openingQty: number | null; inQty: number | null; outQty: number | null;
  qty: number; value: number; unitCost: number | null; netSold: number | null;
  qualifiedOutQty: number | null; noOutPeriod: boolean;
  lastSale: string | null; lastOut: string | null; availableSince: string | null;
  daysWithoutSale: number | null; daysWithoutOut: number | null;
  noMovement: boolean; status: InventoryStatus;
  valueIncluded: boolean; origin: ItemOrigin; dollarShare: number;
  replacementCost: number | null; suggestedFloor: number | null; replacementValue: number | null;
  purchaseMonth: string | null; fxRateUsed: number | null; fxBasis: "manual" | "single_receipt" |
    "latest_receipt_estimate" | "fallback" | "local";
  fxNote: string; costDifference: number | null; replacementValueDifference: number | null;
  currentSellingPrice: number | null; sellingPriceList: string | null; sellingPriceNote: string | null;
  priceGap: number | null; areaM2PerUnit: number | null; costPerM2: number | null;
  issues: string[]; recommendation: string;
};
export type InventoryAnalysis = {
  schema: 1; generatedAt: string; options: InventoryAnalysisOptions;
  errors?: { branchId: string; message: string }[];
  sources: { branchId: string; branch: string; source: InventorySource; stockRows: number; ledgerAvailable: boolean; salesAvailable: boolean }[];
  items: InventoryItemResult[];
  summary: { officialValue: number; totalValue: number; noOutValue: number; noSaleValue: number;
    stagnantValue: number; slowValue: number;
    targetValue: number; targetPercent: number | null; itemCount: number; targetCount: number;
    excludedValue: number; replacementDifferenceValue: number; fxEstimatedCount: number;
    fxMonthlyCount: number; partial: boolean };
};

const EPS = 0.000001;
const num = (value: unknown): number | null => value === null || value === undefined || value === "" ? null :
  Number.isFinite(Number(value)) ? Number(value) : null;
const string = (value: unknown) => typeof value === "string" ? value.trim() : value == null ? "" : String(value);
const date = (value: unknown) => {
  const match = string(value).match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
};
const days = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86400000));
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(EPS, Math.abs(b) * 0.000001);

type MutableItem = InventoryItemResult & { units: Set<string>; ledgerSeen: boolean; valueValid: boolean;
  supplierMonths: Set<string>;
  openingByWarehouse: Map<string, number>; closingByWarehouse: Map<string, number> };

function applyLedger(items: Map<string, MutableItem>, rows: InventoryRawRow[], from: string, to: string) {
  type Movement = { code: string; date: string; voucher: string; type: string; delta: number; out: number };
  const vouchers = new Map<string, Movement>();
  const balances = new Map<string, number>();
  const warehouseKey = (code: string, warehouse: string) => `${code}\u0000${warehouse}`;
  for (const item of items.values()) for (const [warehouse, opening] of item.openingByWarehouse)
    balances.set(warehouseKey(item.code, warehouse), opening);
  const ordered = rows.filter(row => {
    const when = date(row.posting_date) || date(row.date);
    return items.has(string(row.item_code)) && Boolean(when && when >= from && when <= to);
  }).sort((a, b) => {
    const stamp = (row: InventoryRawRow) => string(row.posting_date || row.date) + " " + string(row.posting_time) + " " + string(row.name);
    return stamp(a).localeCompare(stamp(b));
  });
  const rawDeltas = new Map<string, number>();
  for (const row of ordered) {
    const key = warehouseKey(string(row.item_code), string(row.warehouse));
    const reported = num(row.actual_qty) ?? ((num(row.in_qty) ?? 0) - Math.abs(num(row.out_qty) ?? 0));
    rawDeltas.set(key, (rawDeltas.get(key) ?? 0) + reported);
  }
  const useReported = new Set<string>();
  for (const item of items.values()) for (const [warehouse, opening] of item.openingByWarehouse) {
    const key = warehouseKey(item.code, warehouse);
    const closing = item.closingByWarehouse.get(warehouse);
    if (closing !== undefined && close(opening + (rawDeltas.get(key) ?? 0), closing)) useReported.add(key);
  }
  for (const row of ordered) {
    const code = string(row.item_code);
    const when = date(row.posting_date) || date(row.date);
    if (!when) continue;
    const type = string(row.voucher_type);
    const voucher = string(row.voucher_no);
    const warehouse = string(row.warehouse);
    const keyForWarehouse = warehouseKey(code, warehouse);
    const before = balances.get(keyForWarehouse);
    const after = num(row.qty_after_transaction);
    const reportedDelta = num(row.actual_qty) ?? ((num(row.in_qty) ?? 0) - Math.abs(num(row.out_qty) ?? 0));
    // Prefer ERPNext's actual quantity when it reconciles to the official closing balance.
    // Some reconciliation entries report zero even though they replace a nonzero balance;
    // then derive the adjustment from qty_after_transaction instead.
    const delta = !useReported.has(keyForWarehouse) && before !== undefined && after !== null ?
      after - before : reportedDelta;
    if (delta > EPS && (type === "Purchase Receipt" || type === "Purchase Invoice"))
      items.get(code)?.supplierMonths.add(when.slice(0, 7));
    if (before !== undefined) balances.set(keyForWarehouse, after ?? before + delta);
    const key = `${code}\u0000${type}\u0000${voucher || warehouse + when}\u0000${when}`;
    const entry = vouchers.get(key) ?? { code, date: when, type, voucher, delta: 0, out: 0 };
    entry.delta += delta;
    entry.out += Math.max(0, -delta);
    vouchers.set(key, entry);
  }
  const byItem = new Map<string, Movement[]>();
  for (const move of vouchers.values()) {
    const list = byItem.get(move.code) ?? [];
    list.push(move); byItem.set(move.code, list);
  }
  for (const [code, item] of items) {
    const movements = (byItem.get(code) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    item.ledgerSeen = true;
    item.qualifiedOutQty = 0;
    if (item.openingQty === null) continue;
    let balance = item.openingQty;
    let availableSince: string | null = balance > EPS ? from : null;
    let lastOut: string | null = null;
    for (const movement of movements) {
      // A Stock Entry whose positive and negative legs cancel inside this company is an internal transfer.
      const internalTransfer = movement.type === "Stock Entry" && close(movement.delta, 0);
      if (!internalTransfer && movement.out > EPS) {
        lastOut = movement.date;
        item.qualifiedOutQty = (item.qualifiedOutQty ?? 0) + movement.out;
      }
      if (!internalTransfer) {
        const before = balance;
        balance += movement.delta;
        if (balance <= EPS) availableSince = null;
        else if (before <= EPS) availableSince = movement.date;
      }
    }
    item.lastOut = lastOut;
    const warehousesMatch = [...item.closingByWarehouse].every(([warehouse, closing]) => {
      const actual = balances.get(warehouseKey(code, warehouse));
      return actual !== undefined && close(actual, closing);
    });
    if (close(balance, item.qty) && warehousesMatch) item.availableSince = availableSince;
    else item.issues.push("حركات Stock Ledger لا تطابق الرصيد الرسمي؛ مدة التوفر غير مؤكدة.");
  }
}

function applySales(items: Map<string, MutableItem>, rows: InventoryRawRow[], from: string, to: string) {
  for (const item of items.values()) item.netSold = 0;
  for (const row of rows) {
    const item = items.get(string(row.item_code));
    const when = date(row.posting_date);
    if (!item || !when || when < from || when > to) continue;
    if (row.stock_uom && string(row.stock_uom) !== item.unit) {
      item.issues.push("وحدة البيع المخزنية لا تطابق وحدة الصنف؛ راجع معامل التحويل.");
      continue;
    }
    const qty = num(row.stock_qty);
    if (qty === null) { item.issues.push("كمية بيع غير صالحة."); continue; }
    item.netSold = (item.netSold ?? 0) + qty;
    if (qty > EPS && (!item.lastSale || when > item.lastSale)) item.lastSale = when;
  }
}

function recommendation(item: InventoryItemResult) {
  if (item.issues.length) return "مراجعة البيانات قبل اعتماد أي قرار.";
  if (item.status === "severe") return "أولوية عاجلة للتصريف ومراجعة إعادة الطلب.";
  if (item.status === "stagnant") return "إدراج الصنف في خطة التصريف ومراجعة إعادة الطلب.";
  if (item.status === "slow") return "مراجعة سرعة البيع والمخزون قبل إعادة الطلب.";
  if (item.status === "recent") return "متابعة الصنف حديث التوفر دون اعتباره راكداً.";
  if (item.status === "no_sale") return "متابعة البيع خلال الفترة التالية.";
  return "متابعة الاعتيادي للمخزون.";
}

export function replacementCost(unitCost: number | null, setting: InventoryItemSetting,
  oldDollar: number, currentDollar: number, loadingPercent: number) {
  if (unitCost === null || unitCost < 0 || !(oldDollar > 0) || !(currentDollar > 0))
    return { cost: null, floor: null };
  if (setting.origin === "unknown") return { cost: null, floor: null };
  const share = setting.origin === "local" ? 0 : Math.min(100, Math.max(0, setting.dollarShare)) / 100;
  const cost = unitCost * ((1 - share) + share * currentDollar / oldDollar);
  return { cost, floor: cost * (1 + loadingPercent / 100) };
}

export function analyzeInventory(inputs: InventoryBranchInput[], options: InventoryAnalysisOptions): InventoryAnalysis {
  const items: InventoryItemResult[] = [];
  const sources: InventoryAnalysis["sources"] = [];
  for (const input of inputs) {
    const grouped = new Map<string, MutableItem>();
    sources.push({ branchId: input.id, branch: input.name, source: input.source, stockRows: input.stock.length,
      ledgerAvailable: input.ledger !== null, salesAvailable: input.sales !== null });
    for (const row of input.stock) {
      const code = string(row.item_code);
      if (!code) continue;
      const qty = num(row.bal_qty), value = num(row.bal_val);
      const opening = num(row.opening_qty), incoming = num(row.in_qty), outgoing = num(row.out_qty);
      const unit = string(row.stock_uom);
      const current = grouped.get(code) ?? {
        branchId: input.id, branch: input.name, code, name: string(row.item_name) || code,
        group: string(row.item_group), unit, warehouses: [], openingQty: 0, inQty: 0,
        outQty: 0, qty: 0, value: 0, unitCost: null, netSold: null,
        qualifiedOutQty: null, noOutPeriod: false, lastSale: null,
        lastOut: null, availableSince: null, daysWithoutSale: null, daysWithoutOut: null, noMovement: false,
        status: "unconfirmed" as InventoryStatus, valueIncluded: false,
        origin: "unknown" as ItemOrigin, dollarShare: 100, replacementCost: null,
        suggestedFloor: null, replacementValue: null, purchaseMonth: null, fxRateUsed: null,
        fxBasis: "fallback" as const, fxNote: "", costDifference: null,
        replacementValueDifference: null, currentSellingPrice: null,
        sellingPriceList: null, sellingPriceNote: null, priceGap: null,
        areaM2PerUnit: null, costPerM2: null, issues: [], recommendation: "",
        units: new Set<string>(), supplierMonths: new Set<string>(), ledgerSeen: false, valueValid: true,
        openingByWarehouse: new Map<string, number>(), closingByWarehouse: new Map<string, number>(),
      };
      if (unit) current.units.add(unit);
      const warehouse = string(row.warehouse);
      if (warehouse && !current.warehouses.includes(warehouse)) current.warehouses.push(warehouse);
      if (opening !== null) current.openingByWarehouse.set(warehouse,
        (current.openingByWarehouse.get(warehouse) ?? 0) + opening);
      if (qty !== null) current.closingByWarehouse.set(warehouse,
        (current.closingByWarehouse.get(warehouse) ?? 0) + qty);
      if (qty === null || value === null || opening === null || incoming === null || outgoing === null)
        current.issues.push(`بيانات كمية أو قيمة ناقصة في ${warehouse || "مستودع غير محدد"}.`);
      if (qty === null || value === null) current.valueValid = false;
      if (qty !== null) current.qty += qty;
      if (value !== null) current.value += value;
      if (opening === null) current.openingQty = null;
      else if (current.openingQty !== null) current.openingQty += opening;
      if (incoming === null) current.inQty = null;
      else if (current.inQty !== null) current.inQty += incoming;
      if (outgoing === null) current.outQty = null;
      else if (current.outQty !== null) current.outQty += outgoing;
      if (qty !== null && opening !== null && incoming !== null && outgoing !== null &&
        !close(opening + incoming - outgoing, qty)) current.issues.push(`اختلاف معادلة الرصيد في ${warehouse || "مستودع غير محدد"}.`);
      grouped.set(code, current);
    }
    if (input.ledger) applyLedger(grouped, input.ledger, options.from, input.source.asOf);
    if (input.sales) applySales(grouped, input.sales, options.from, input.source.asOf);
    for (const item of grouped.values()) {
      if (item.units.size !== 1) { item.issues.push("وحدة المخزون غير موحدة أو غير معروفة بين المستودعات."); item.valueValid = false; }
      if (item.qty <= EPS && Math.abs(item.value) > EPS) item.issues.push("رصيد صفري أو سالب مع قيمة مخزون؛ راجع ERPNext.");
      if (item.qty > EPS && item.value < -EPS) { item.issues.push("قيمة مخزون سالبة لرصيد موجب."); item.valueValid = false; }
      if (item.qty > EPS && item.value >= 0) item.unitCost = item.value / item.qty;
      item.noMovement = item.openingQty !== null && item.openingQty > EPS &&
        item.inQty !== null && close(item.inQty, 0) && item.outQty !== null && close(item.outQty, 0);
      if (!input.ledger && item.noMovement) item.availableSince = options.from;
      if (!input.ledger && item.noMovement) item.qualifiedOutQty = 0;
      item.noOutPeriod = item.qty > EPS && item.availableSince !== null &&
        item.availableSince <= options.from && item.qualifiedOutQty !== null && close(item.qualifiedOutQty, 0);
      if (item.qty > EPS && item.netSold !== null && item.issues.length === 0) {
        const lastRelevant = [item.lastSale, item.availableSince].filter((v): v is string => Boolean(v)).sort().at(-1);
        item.daysWithoutSale = lastRelevant ? days(lastRelevant, input.source.asOf) : null;
        const lastPhysical = [item.lastOut, item.availableSince].filter((v): v is string => Boolean(v)).sort().at(-1);
        item.daysWithoutOut = lastPhysical ? days(lastPhysical, input.source.asOf) : null;
        if (item.netSold <= EPS && !item.lastSale) {
          if (!item.availableSince) item.status = "unconfirmed";
          else if (item.qualifiedOutQty !== null && close(item.qualifiedOutQty, 0) &&
            item.daysWithoutOut !== null && item.daysWithoutOut >= 365) item.status = "severe";
          else if (item.qualifiedOutQty !== null && close(item.qualifiedOutQty, 0) &&
            item.daysWithoutOut !== null && item.daysWithoutOut >= 180) item.status = "stagnant";
          else if (item.availableSince > options.from) item.status = "recent";
          else item.status = "no_sale";
        } else if (item.netSold > EPS && item.qualifiedOutQty !== null && item.qualifiedOutQty > EPS &&
          item.qualifiedOutQty / item.qty * 100 <= options.slowPercent) item.status = "slow";
        else item.status = "active";
      } else if (item.qty <= EPS) item.status = "none";
      const setting = input.settings?.[item.code] ?? { origin: "imported" as const, dollarShare: 100 };
      item.origin = setting.origin; item.dollarShare = setting.dollarShare;
      const supplierMonths = [...item.supplierMonths].sort();
      const manualMonth = setting.purchaseMonth && /^20\d{2}-(0[1-9]|1[0-2])$/.test(setting.purchaseMonth) &&
        setting.purchaseMonth <= input.source.asOf.slice(0, 7) ?
        setting.purchaseMonth : null;
      item.purchaseMonth = manualMonth ?? supplierMonths.at(-1) ?? null;
      item.fxBasis = setting.origin === "local" ? "local" : manualMonth ? "manual" :
        supplierMonths.length === 1 && item.openingQty !== null && item.openingQty <= EPS ?
          "single_receipt" : supplierMonths.length ? "latest_receipt_estimate" : "fallback";
      const monthlyRate = item.purchaseMonth ? options.monthlyDollar?.[item.purchaseMonth] : undefined;
      const oldRate = typeof monthlyRate === "number" && monthlyRate > 0 ? monthlyRate : options.oldDollar;
      item.fxRateUsed = setting.origin === "local" || setting.origin === "unknown" ? null : oldRate;
      item.fxNote = setting.origin === "unknown" ? "منشأ الصنف غير محدد؛ لا تُحسب تكلفة الإحلال." :
        setting.origin === "local" ? "صنف محلي؛ لا يُطبّق سعر الدولار." :
        item.fxBasis === "manual" && monthlyRate ? `شهر الشراء محدد يدوياً: ${item.purchaseMonth}.` :
          item.fxBasis === "single_receipt" && monthlyRate ? `شهر توريد واحد ظاهر في الفترة: ${item.purchaseMonth}.` :
            item.fxBasis === "latest_receipt_estimate" && monthlyRate ?
              `تقدير بسعر آخر شهر توريد ظاهر (${item.purchaseMonth})؛ قد يحتوي الرصيد دفعات أقدم.` :
              item.purchaseMonth && !monthlyRate ?
                `سعر ${item.purchaseMonth} غير محفوظ؛ استُخدم سعر الشراء العام ${options.oldDollar} كتقدير.` :
                `شهر شراء الرصيد غير مثبت؛ استُخدم سعر الشراء العام ${options.oldDollar} كتقدير.`;
      const price = replacementCost(item.unitCost, setting, oldRate, options.currentDollar, options.loadingPercent);
      item.replacementCost = price.cost; item.suggestedFloor = price.floor;
      item.replacementValue = price.cost === null || item.qty <= EPS ? null : item.qty * price.cost;
      item.costDifference = price.cost === null || item.unitCost === null ? null : price.cost - item.unitCost;
      item.replacementValueDifference = item.costDifference === null || item.qty <= EPS ? null :
        item.qty * item.costDifference;
      const selling = input.prices?.[item.code];
      if (selling) {
        item.sellingPriceList = selling.priceList;
        const factor = selling.unit === item.unit ? 1 : selling.conversionFactor;
        if (selling.currency !== "LYD") item.sellingPriceNote = "سعر البيع بعملة غير الدينار؛ لا تُجرى مقارنة.";
        else if (!factor || factor <= 0) item.sellingPriceNote = "سعر البيع بوحدة مختلفة دون معامل تحويل موثوق.";
        else {
          item.currentSellingPrice = selling.rate / factor;
          if (item.replacementCost !== null) item.priceGap = item.currentSellingPrice - item.replacementCost;
        }
      }
      const area = /^(متر مربع|متر مربّع|م2|m2|m²|sqm|square meter)$/i.test(item.unit) ? 1 : input.areas?.[item.code];
      if (area && area > 0) {
        item.areaM2PerUnit = area;
        item.costPerM2 = item.unitCost === null ? null : item.unitCost / area;
      }
      item.valueIncluded = item.qty > EPS && item.value >= 0 && item.valueValid;
      item.recommendation = recommendation(item);
      if (item.netSold !== null && item.netSold < -EPS)
        item.recommendation += " صافي المرتجعات تجاوز مبيعات الفترة؛ راجع السبب قبل تقدير الطلب.";
      if (item.priceGap !== null && item.priceGap < -EPS)
        item.recommendation += " سعر البيع الحالي أقل من تكلفة الإحلال التقديرية؛ راجع قائمة الأسعار.";
      if (item.origin === "unknown") item.recommendation += " حدّد منشأ الصنف قبل تقدير تكلفة الإحلال.";
      const { units: _units, supplierMonths: _supplierMonths, ledgerSeen: _ledgerSeen, valueValid: _valueValid,
        openingByWarehouse: _openingByWarehouse, closingByWarehouse: _closingByWarehouse, ...result } = item;
      void _units; void _supplierMonths; void _ledgerSeen; void _valueValid;
      void _openingByWarehouse; void _closingByWarehouse;
      items.push(result);
    }
  }
  const totalValue = items.filter(item => item.valueIncluded).reduce((sum, item) => sum + item.value, 0);
  const officialValue = items.reduce((sum, item) => sum + item.value, 0);
  const noSaleValue = items.filter(item => item.valueIncluded && ["no_sale", "stagnant", "severe"].includes(item.status))
    .reduce((sum, item) => sum + item.value, 0);
  const noOutValue = items.filter(item => item.valueIncluded && item.noOutPeriod)
    .reduce((sum, item) => sum + item.value, 0);
  const stagnantValue = items.filter(item => item.valueIncluded && ["stagnant", "severe"].includes(item.status))
    .reduce((sum, item) => sum + item.value, 0);
  const slowValue = items.filter(item => item.valueIncluded && item.status === "slow")
    .reduce((sum, item) => sum + item.value, 0);
  const targetValue = stagnantValue + slowValue;
  const order: Record<InventoryStatus, number> = { severe: 0, stagnant: 1, no_sale: 2, slow: 3,
    recent: 4, unconfirmed: 5, active: 6, none: 7 };
  items.sort((a, b) => order[a.status] - order[b.status] || (b.daysWithoutSale ?? -1) - (a.daysWithoutSale ?? -1) ||
    b.value - a.value || a.code.localeCompare(b.code));
  return { schema: 1, generatedAt: new Date().toISOString(), options, sources, items,
    summary: { officialValue, totalValue, noOutValue, noSaleValue, stagnantValue, slowValue, targetValue,
      targetPercent: totalValue > EPS ? targetValue / totalValue * 100 : null,
      itemCount: items.length,
      targetCount: items.filter(item => item.valueIncluded && ["stagnant", "severe", "slow"].includes(item.status)).length,
      replacementDifferenceValue: items.filter(item => item.valueIncluded)
        .reduce((sum, item) => sum + (item.replacementValueDifference ?? 0), 0),
      fxEstimatedCount: items.filter(item => item.qty > EPS && item.origin === "imported" &&
        !((item.fxBasis === "manual" || item.fxBasis === "single_receipt") &&
          item.purchaseMonth && options.monthlyDollar?.[item.purchaseMonth])).length,
      fxMonthlyCount: items.filter(item => item.qty > EPS && item.origin === "imported" &&
        (item.fxBasis === "manual" || item.fxBasis === "single_receipt") && item.purchaseMonth &&
        Boolean(options.monthlyDollar?.[item.purchaseMonth])).length,
      excludedValue: items.filter(item => !item.valueIncluded).reduce((sum, item) => sum + Math.max(0, item.value), 0),
      partial: sources.some(source => source.source.kind === "upload" || !source.ledgerAvailable || !source.salesAvailable ||
        Boolean(source.source.coverage && (source.source.coverage.completeMonths !== source.source.coverage.totalMonths ||
          source.source.coverage.continuityProblems.length))) ||
        items.some(item => item.issues.length > 0) } };
}
