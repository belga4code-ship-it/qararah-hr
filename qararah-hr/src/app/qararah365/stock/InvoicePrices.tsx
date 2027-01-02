import { useEffect, useState } from "react";
import { priceKey } from "@/lib/stock-review";
import { priceBatchSize, type ItemPrices } from "@/lib/stock-invoice-prices";

export const priceHeaders = ["سعر آخر شراء", "تاريخ آخر فاتورة شراء", "المورّد", "سعر آخر فاتورة بيع", "تاريخ آخر فاتورة بيع"];
const rateFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

function invoiceDate(date: string) {
  return date.split("-").reverse().join("/");
}

function display(price: ItemPrices["sale"] | undefined, date = false) {
  if (price === undefined) return "جارٍ الجلب…";
  if (price === "error") return "تعذّر الجلب";
  if (!price) return "لا توجد فاتورة";
  if (date) return invoiceDate(price.date);
  return rateFormat.format(price.rate) + " " + (price.currency === "LYD" ? "د.ل" : price.currency) + " / " + price.unit;
}

export function priceValues(prices?: ItemPrices) {
  const source = prices?.purchaseSource;
  const purchase = prices?.purchase;
  const supplier = source?.supplier || (source || (purchase && purchase !== "error") ? "المورّد غير مسجّل" : display(purchase));
  return [display(purchase), source ? invoiceDate(source.date) : display(purchase, true), supplier,
    display(prices?.sale), display(prices?.sale, true)];
}

export function PriceCells({ prices }: { prices?: ItemPrices }) {
  return <>{priceValues(prices).map((value, i) =>
    <td key={priceHeaders[i]} data-label={priceHeaders[i]}><bdi>{value}</bdi></td>)}</>;
}

export function useInvoicePrices(to: string, items: { branch: string; code: string }[]) {
  const [prices, setPrices] = useState(new Map<string, ItemPrices>());
  const missing = items.filter(item => !prices.has(priceKey(item.branch, item.code)));
  const branch = missing[0]?.branch ?? "";
  const codes = [...new Set(missing.filter(item => item.branch === branch).map(item => item.code))];
  const params = new URLSearchParams({ branch, to });
  let size = 0;
  for (const code of codes.slice(0, priceBatchSize)) {
    size += encodeURIComponent(code).length + 12;
    if (size > 4600 && params.has("code")) break;
    params.append("code", code);
  }
  const query = params.has("code") ? params.toString() : "";
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      let batch: ItemPrices[];
      try {
        const response = await fetch("/api/qararah365/stock/prices?" + query, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw Error();
        batch = await response.json();
      } catch {
        batch = new URLSearchParams(query).getAll("code").map(code => ({ code, sale: "error", purchase: "error" }));
      }
      if (!controller.signal.aborted) setPrices(previous => {
        const next = new Map(previous);
        const received = new Map(batch.map(entry => [entry.code, entry]));
        for (const code of new URLSearchParams(query).getAll("code"))
          next.set(priceKey(branch, code), received.get(code) ?? { code, sale: "error", purchase: "error" });
        return next;
      });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, branch]);

  const failed = (item?: ItemPrices) => item?.sale === "error" || item?.purchase === "error";
  return {
    prices, loading: !!query, failed: items.some(({ branch, code }) => failed(prices.get(priceKey(branch, code)))),
    reset: () => setPrices(new Map()),
    retry: () => setPrices(previous => new Map([...previous].filter(([, item]) => !failed(item)))),
  };
}
