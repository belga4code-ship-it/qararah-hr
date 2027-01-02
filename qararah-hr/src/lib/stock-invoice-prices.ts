type InvoiceType = "Sales" | "Purchase";
type InvoiceLine = {
  supplier_name?: string | null; supplier?: string | null;
  name: string; posting_date: string; currency: string;
  item_code: string; idx: number; rate: number | string | null; uom: string;
};
export type InvoicePrice = { rate: number; currency: string; unit: string; date: string };
// null means no eligible invoice. A failed read must never look like no history or a zero price.
type Price = InvoicePrice | null | "error";
type PurchaseSource = { date: string; supplier: string | null };
export type ItemPrices = { code: string; purchase: Price; sale: Price; purchaseSource?: PurchaseSource };
export const priceBatchSize = 60;

export function priceRequest(params: URLSearchParams) {
  const codes = params.getAll("code");
  const to = params.get("to") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(Date.parse(to)) ||
    new Date(to).toISOString().slice(0, 10) !== to ||
    !codes.length || codes.length > priceBatchSize || codes.some(code => !code.trim() || code.length > 140) ||
    encodeURIComponent(JSON.stringify(codes)).length > 4800) return null;
  return { to, codes: [...new Set(codes)] };
}

type RequestPage = (path: string, params: Record<string, string>) => Promise<{ data: InvoiceLine[] }>;

export async function invoicePrices(company: string, to: string, codes: string[], request: RequestPage): Promise<ItemPrices[]> {
  const sources = new Map<string, PurchaseSource>();
  async function latest(kind: InvoiceType) {
    const found = new Map<string, Price>(codes.map(code => [code, "error"]));
    let pending = codes;
    // Ask for newest lines first. Remove resolved items on each pass so a frequently
    // sold item cannot hide the last invoice of a slow-moving item behind the page limit.
    try {
      for (let pass = 0; pending.length && pass < 8; pass++) {
        const child = kind + " Invoice Item";
        const { data } = await request("/api/resource/" + kind + "%20Invoice", {
          fields: JSON.stringify(["name", "currency", "posting_date", "posting_time", "creation",
            ...(kind === "Purchase" ? ["supplier_name", "supplier"] : []),
            "items.item_code", "items.rate", "items.uom", "items.idx"]),
          filters: JSON.stringify([["company", "=", company], ["docstatus", "=", 1], ["is_return", "=", 0],
            ["posting_date", "<=", to], [child, "stock_qty", ">", 0], [child, "item_code", "in", pending]]),
          order_by: "posting_date desc, posting_time desc, creation desc, name desc",
          limit_page_length: "500",
        });
        if (!Array.isArray(data)) throw Error("Missing invoice lines");
        const latestLines = new Map<string, InvoiceLine>();
        for (const line of data) {
          if (!pending.includes(line.item_code) || !line.name || !/^\d{4}-\d{2}-\d{2}$/.test(line.posting_date) ||
              line.posting_date > to) throw Error("Invalid invoice line");
          const current = latestLines.get(line.item_code);
          if (!current || (current.name === line.name && Number(line.idx) > Number(current.idx)))
            latestLines.set(line.item_code, line);
        }
        for (const [code, line] of latestLines) {
          // Keep the invoice identity even if its rate or unit cannot be displayed.
          if (kind === "Purchase") sources.set(code, {
            date: line.posting_date,
            supplier: line.supplier_name?.trim() || line.supplier?.trim() || null,
          });
          const rate = Number(line.rate);
          found.set(code, line.rate != null && String(line.rate).trim() && Number.isFinite(rate) && line.currency && line.uom
            ? { rate, currency: line.currency, unit: line.uom, date: line.posting_date } : "error");
        }
        pending = pending.filter(code => !latestLines.has(code));
        if (data.length < 500) {
          for (const code of pending) found.set(code, null);
          break;
        }
      }
    } catch {
      // Keep resolved items and the independent result from the other invoice type.
    }
    return found;
  }
  const [purchases, sales] = await Promise.all([latest("Purchase"), latest("Sales")]);
  return codes.map(code => ({ code, purchase: purchases.get(code)!, sale: sales.get(code)!, purchaseSource: sources.get(code) }));
}
