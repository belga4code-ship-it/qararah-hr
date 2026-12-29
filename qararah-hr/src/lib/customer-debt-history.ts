import type { CollectionGroupRow, CollectionReceipt } from "./customer-group-collections";

export type DebtHistory = { lastPayment: string | null; lastPurchase: string | null };

export function debtLeaders(rows: CollectionGroupRow[], limit: 20 | 100 = 20) {
  return rows.filter(row => Math.round(row.closingDebt * 1000) >= 1000000)
    .sort((a, b) => b.closingDebt - a.closingDebt).slice(0, limit);
}

export async function debtHistory(rows: CollectionGroupRow[], receipts: CollectionReceipt[] | null,
  company: string, asOf: string, base: URL, request: (url: URL, timeout: number) => Promise<Record<string, unknown>>,
  limit: 20 | 100 = 20) {
  const last = new Map<string, string>();
  for (const receipt of receipts ?? []) {
    const key = JSON.stringify([receipt.party, receipt.paid_from_account_currency.trim()]);
    if (receipt.paid_amount > 0 && receipt.posting_date <= asOf && receipt.posting_date > (last.get(key) ?? ""))
      last.set(key, receipt.posting_date);
  }
  const queue = debtLeaders(rows, limit);
  const deadline = Date.now() + 25000;
  async function latest(code: string, currency: string, payment: boolean) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || !code || !currency) return null;
    const url = new URL(payment ? "/api/resource/Payment%20Entry" : "/api/resource/Sales%20Invoice", base);
    const filters = payment ? [["payment_type", "=", "Receive"], ["party_type", "=", "Customer"],
      ["party", "=", code], ["paid_from_account_currency", "=", currency], ["paid_amount", ">", 0]] :
      [["customer", "=", code], ["party_account_currency", "=", currency], ["is_return", "=", 0]];
    url.search = new URLSearchParams({ fields: '["posting_date"]', order_by: "posting_date desc, name desc",
      limit_page_length: "1", filters: JSON.stringify([["company", "=", company], ["docstatus", "=", 1],
        ["posting_date", "<=", asOf], ...filters]) }).toString();
    try {
      const { data } = await request(url, Math.min(6000, remaining));
      const date = Array.isArray(data) && data[0]?.posting_date;
      return typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && date <= asOf &&
        new Date(date).toISOString().startsWith(date) ? date : null;
    } catch { return null; }
  }
  // Fetch older receipts for ranks 21–100 in groups while looking up the first twenty.
  // Some ERPNext versions disallow aggregates. Fall back to the individual lookup there.
  async function olderPayments() {
    const missing = queue.slice(20).filter(r => r.customerCode && !last.has(JSON.stringify([r.customerCode, r.currency])));
    for (const currency of new Set(missing.map(r => r.currency))) {
      const codes = missing.filter(r => r.currency === currency).map(r => r.customerCode);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const url = new URL("/api/resource/Payment%20Entry", base);
      url.search = new URLSearchParams({ fields: '["party","max(posting_date) as latest"]',
        group_by: "party", order_by: "party asc", limit_page_length: String(codes.length),
        filters: JSON.stringify([["company","=",company],["docstatus","=",1],["posting_date","<=",asOf],
          ["payment_type","=","Receive"],["party_type","=","Customer"],["party","in",codes],
          ["paid_from_account_currency","=",currency],["paid_amount",">",0]]) }).toString();
      try {
        const { data } = await request(url, Math.min(6000, remaining));
        if (!Array.isArray(data) || !data.every(r => codes.includes(r?.party) &&
          typeof r.latest === "string" && /^\d{4}-\d\d-\d\d$/.test(r.latest) && r.latest <= asOf &&
          new Date(r.latest).toISOString().startsWith(r.latest))) continue;
        for (const code of codes) last.set(JSON.stringify([code,currency]), "");
        for (const row of data) last.set(JSON.stringify([row.party,currency]),row.latest);
      } catch { /* Individual queries below share the same deadline. */ }
    }
  }
  const batch = olderPayments();
  const history: DebtHistory[] = [];
  let next = 0;
  async function worker() {
    while (next < queue.length) {
      const index = next++;
      if (index >= 20) await batch;
      const { customerCode: code = "", currency } = queue[index];
      const lastPayment = last.get(JSON.stringify([code, currency])) ?? await latest(code, currency, true);
      history[index] = { lastPayment: lastPayment || null, lastPurchase: index >= 20 ? null : await latest(code, currency, false) };
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return history;
}

// Keep counts aligned with the same ranked customer/currency accounts used by the PDF.
export async function debtInvoiceCounts(rows: CollectionGroupRow[], company: string, from: string, asOf: string,
  base: URL, request: (url: URL, timeout: number) => Promise<Record<string, unknown>>) {
  const ranked = debtLeaders(rows, 100);
  const counts = new Array<number | null>(ranked.length).fill(null);
  const deadline = Date.now() + 12000;
  for (const currency of new Set(ranked.map(row => row.currency))) {
    const codes = [...new Set(ranked.filter(r => r.currency === currency).map(r => r.customerCode)
      .filter((code): code is string => Boolean(code)))];
    for (let i = 0; i < codes.length; i += 50) {
      const batch = codes.slice(i, i + 50);
      async function query(grouped: boolean, offset = 0) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw Error("Invoice count deadline");
        const url = new URL("/api/resource/Sales%20Invoice", base);
        url.search = new URLSearchParams({
          fields: grouped ? '["customer","count(name) as invoice_count"]' : '["customer","name"]',
          ...(grouped ? { group_by: "customer", order_by: "customer asc" } : { order_by: "name asc" }),
          limit_page_length: "500", limit_start: String(offset),
          filters: JSON.stringify([["company","=",company],["docstatus","=",1],["is_return","=",0],
            ["posting_date",">=",from],["posting_date","<=",asOf],["party_account_currency","=",currency],
            ["customer","in",batch]]),
        }).toString();
        const { data } = await request(url, Math.min(6000,remaining));
        if (!Array.isArray(data) || data.some(r => !batch.includes(r?.customer))) throw Error("Invalid invoice data");
        return data;
      }
      const totals = new Map<string,number>();
      try {
        try {
          for (const r of await query(true)) {
            const n = Number(r.invoice_count);
            if (!Number.isSafeInteger(n) || n < 1 || totals.has(r.customer)) throw Error("Invalid invoice count");
            totals.set(r.customer,n);
          }
        } catch {
          // ERPNext installations that restrict aggregate fields can still list submitted invoices.
          totals.clear();
          const seen = new Set<string>();
          for (let offset = 0; ; offset += 500) {
            const page = await query(false,offset);
            for (const r of page) {
              if (!r.name || seen.has(r.name)) throw Error("Incomplete invoice page");
              seen.add(r.name);
              totals.set(r.customer,(totals.get(r.customer) ?? 0) + 1);
            }
            if (page.length < 500) break;
          }
        }
        ranked.forEach((row,index) => {
          if (row.currency === currency && row.customerCode && batch.includes(row.customerCode))
            counts[index] = totals.get(row.customerCode) ?? 0;
        });
      } catch { /* A failed batch stays unavailable, never a false zero. */ }
    }
  }
  return counts;
}
