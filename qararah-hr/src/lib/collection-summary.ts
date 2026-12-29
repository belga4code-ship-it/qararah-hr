import type { CollectionGroupRow } from "./customer-group-collections";

type Total = { sales: number; received: number | null; debt: number; net: number; excluded: number };

export function collectionSummary(source: CollectionGroupRow[], minimum: number | null, search = "") {
  const term = search.trim().toLowerCase();
  const currencies = new Map<string, Total>();
  const customers = new Set<string>();
  const rows = source.filter(row => {
    if (term && !row.group.toLowerCase().includes(term)) return false;
    const debt = Math.round(row.closingDebt * 1000) / 1000;
    if (minimum !== null && debt <= 0) return false;
    const total = currencies.get(row.currency) ?? { sales: 0, received: 0, debt: 0, net: 0, excluded: 0 };
    currencies.set(row.currency, total);
    if (minimum !== null && debt < minimum) {
      total.excluded += row.closingDebt;
      return false;
    }
    customers.add(row.customerCode ?? row.group);
    total.sales += row.totalInvoiced;
    total.received = total.received === null || row.totalCashReceived === null ? null : total.received + row.totalCashReceived;
    total.debt += row.closingDebt;
    total.net += row.closingDebt - row.closingCredit;
    return true;
  });
  return { rows, currencies, minimum, count: customers.size, searched: Boolean(term) };
}

export type CollectionSummary = ReturnType<typeof collectionSummary>;
