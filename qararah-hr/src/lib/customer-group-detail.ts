import type { CollectionLedgerRow, CollectionMonthInput, CollectionReceipt } from "./customer-group-collections";
export type CustomerCollectionDetail = { group: string; currency: string; code: string; name: string;
  invoiced: number; returned: number | null; cashReceived: number | null; closingDebt: number; closingCredit: number };
function amount(row: CollectionLedgerRow, key: string) {
  const value = row[`${key}_in_account_currency`] ?? row[key];
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)))
    throw new Error("كشف العميل غير مكتمل؛ لا يمكن اعتماد التفاصيل.");
  return Number(value);
}
export function analyzeCustomerCollectionDetails(months: CollectionMonthInput[], receipts: CollectionReceipt[] | null,
  groups: Map<string, string>): CustomerCollectionDetail[] {
  const result = new Map<string, CustomerCollectionDetail>();
  const lastMonth = months.at(-1)?.month;
  const ensure = (group: string, currency: string, code: string, name: string) => {
    const key = `${group}\u0000${currency}\u0000${code}`;
    let row = result.get(key);
    if (!row) { row = { group, currency, code, name, invoiced: 0, returned: 0, cashReceived: receipts === null ? null : 0,
      closingDebt: 0, closingCredit: 0 }; result.set(key, row); }
    else if (row.name === code && name !== code) row.name = name;
    return row;
  };
  for (const month of months) for (const ledger of month.rows) {
    const code = String(ledger.party || "").trim();
    if (!code) continue;
    const group = groups.get(code) || String(ledger.customer_group || "").trim() || "غير محدد";
    const currency = String(ledger.account_currency || ledger.currency || "عملة غير محددة").trim();
    const name = String(ledger.customer_name || ledger.party_name || code).trim();
    const row = ensure(group, currency, code, name);
    row.invoiced += amount(ledger, "invoiced_amount");
    const returned = ledger.return_amount_in_account_currency ?? ledger.return_amount;
    if (returned === null || returned === undefined || returned === "" || !Number.isFinite(Number(returned))) row.returned = null;
    else if (row.returned !== null) row.returned += Number(returned);
    if (month.month === lastMonth) {
      const closing = amount(ledger, "closing_balance");
      row.closingDebt += Math.max(0, closing); row.closingCredit += Math.max(0, -closing);
    }
  }
  const seen = new Set<string>();
  for (const receipt of receipts || []) {
    if (seen.has(receipt.name) || !Number.isFinite(receipt.paid_amount) || receipt.paid_amount <= 0 ||
      !months.some(month => month.month === receipt.posting_date.slice(0, 7))) continue;
    seen.add(receipt.name);
    const group = groups.get(receipt.party) || "غير محدد";
    const currency = receipt.paid_from_account_currency.trim() || "عملة غير محددة";
    const row = ensure(group, currency, receipt.party, receipt.party);
    row.cashReceived = (row.cashReceived ?? 0) + receipt.paid_amount;
  }
  return [...result.values()].sort((a, b) => a.group.localeCompare(b.group, "ar") ||
    a.currency.localeCompare(b.currency, "ar") || b.invoiced - a.invoiced || a.name.localeCompare(b.name, "ar"));
}
