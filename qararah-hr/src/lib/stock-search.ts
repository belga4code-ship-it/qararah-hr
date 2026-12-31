import type { StockRow } from "./erpnext-stock";

function normalize(value: unknown) {
  return String(value ?? "").normalize("NFKC").toLowerCase()
    .replace(/[ـ\u064b-\u065f\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660));
}

export function stockSearch(query: string, warehouse: string) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  return (row: StockRow) => {
    if (warehouse && row.warehouse !== warehouse) return false;
    if (!terms.length) return true;
    const text = normalize(row.item_name) + " " + normalize(row.item_code);
    return terms.every(term => text.includes(term));
  };
}
