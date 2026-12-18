import "server-only";
import { stockRequest, fetchStock } from "@/lib/erpnext-stock";
import { branchConnections } from "@/lib/erpnext-sales";

type PurchaseCost = { usd: number; date: string; invoice: string };

export async function fetchPricingInputs(branch: string, date: string) {
  const invoices = await stockRequest("holding", "/api/resource/Purchase%20Invoice", {
    fields: JSON.stringify(["name", "posting_date", "conversion_rate"]),
    filters: JSON.stringify([
      ["company", "=", (await branchConnections()).find(b => b.id === "holding")!.company],
      ["docstatus", "=", 1], ["currency", "=", "USD"], ["posting_date", "<=", date],
    ]),
    order_by: "posting_date desc, creation desc", limit_page_length: "100",
  });
  if (!Array.isArray(invoices.data)) throw new Error("تعذر قراءة فواتير القابضة.");
  const costs = new Map<string, PurchaseCost>();
  for (let i = 0; i < invoices.data.length; i += 8) {
    const batch = await Promise.all(invoices.data.slice(i, i + 8).map(async (invoice: { name: string }) =>
      (await stockRequest("holding", "/api/resource/Purchase%20Invoice/" + encodeURIComponent(invoice.name), {})).data));
    for (const invoice of batch) for (const item of invoice.items ?? []) {
      const factor = Number(item.conversion_factor);
      const netRate = Number(item.net_rate);
      if (item.item_code && !costs.has(item.item_code) && factor > 0 && Number.isFinite(netRate) && netRate > 0)
        costs.set(item.item_code, { usd: netRate / factor, date: invoice.posting_date, invoice: invoice.name });
    }
  }
  const stock = await fetchStock(branch, "Stock Balance", date, date, "", "");
  const items = new Map<string, { code: string; name: string; group: string; unit: string; qty: number; value: number; cost: PurchaseCost | null }>();
  for (const row of stock.rows) {
    const code = String(row.item_code || "");
    if (!code) continue;
    const entry = items.get(code) ?? {
      code, name: String(row.item_name || code), group: String(row.item_group || ""),
      unit: String(row.stock_uom || ""), qty: 0, value: 0, cost: costs.get(code) ?? null,
    };
    entry.qty += Number(row.bal_qty) || 0;
    entry.value += Number(row.bal_val) || 0;
    items.set(code, entry);
  }
  return { items: [...items.values()], invoicesChecked: invoices.data.length, branch: stock.branch };
}
