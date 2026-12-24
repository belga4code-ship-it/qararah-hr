import type { InventoryAnalysis, InventoryItemResult } from "./inventory-analysis";

export type InventoryTransfer = { code: string; from: string; to: string; qty: number; unit: string; value: number | null };

// Allocations are suggestions based on physical balances; reservations and incoming orders
// are not included because the saved inventory report does not contain them.
export function inventoryTransfers(report: InventoryAnalysis): InventoryTransfer[] {
  if (report.summary.partial || report.sources.length < 2 ||
      report.sources.some(source => source.source.asOf !== report.options.to)) return [];
  const months = Math.max(1, (Date.parse(report.options.to) - Date.parse(report.options.from)) / (30.44 * 86400000));
  const candidates: { source: InventoryItemResult; target: InventoryItemResult; shortage: number }[] = [];
  for (const source of report.items.filter(item => ["severe", "stagnant"].includes(item.status) &&
      item.qty > 0 && item.unit && item.issues.length === 0)) {
    for (const target of report.items.filter(item => item.code === source.code && item.branchId !== source.branchId &&
        item.unit === source.unit && item.name === source.name && item.netSold !== null && item.netSold > 0 &&
        item.qty >= 0 && item.issues.length === 0)) {
      const shortage = Math.max(0, target.netSold! / months * report.options.targetCoverageMonths - target.qty);
      if (shortage > 0) candidates.push({ source, target, shortage });
    }
  }
  candidates.sort((a, b) => b.shortage - a.shortage || a.source.code.localeCompare(b.source.code) ||
    a.source.branchId.localeCompare(b.source.branchId) || a.target.branchId.localeCompare(b.target.branchId));
  const senderRemaining = new Map<string, number>();
  const receiverRemaining = new Map<string, number>();
  const results: InventoryTransfer[] = [];
  for (const { source, target, shortage } of candidates) {
    const senderKey = `${source.branchId}\u0000${source.code}`;
    const receiverKey = `${target.branchId}\u0000${target.code}`;
    const available = senderRemaining.get(senderKey) ?? source.qty;
    const need = receiverRemaining.get(receiverKey) ?? shortage;
    const qty = Math.min(available, need);
    if (!(qty > 0)) continue;
    senderRemaining.set(senderKey, available - qty);
    receiverRemaining.set(receiverKey, need - qty);
    results.push({ code: source.code, from: source.branch, to: target.branch, qty, unit: source.unit,
      value: source.unitCost === null ? null : qty * source.unitCost });
  }
  return results;
}

export function inventoryComparison(report: InventoryAnalysis) {
  const codes = new Map<string, Map<string, InventoryItemResult>>();
  for (const item of report.items) {
    const branches = codes.get(item.code) ?? new Map<string, InventoryItemResult>();
    branches.set(item.branchId, item);
    codes.set(item.code, branches);
  }
  return [...codes].sort(([a], [b]) => a.localeCompare(b)).map(([code, branches]) => ({ code, branches }));
}
