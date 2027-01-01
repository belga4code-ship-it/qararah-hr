import { useState } from "react";
import type { StockRow } from "@/lib/erpnext-stock";
import type { ItemPrices } from "@/lib/stock-invoice-prices";
import { compareStock } from "@/lib/stock-review";
import { itemUnit } from "@/lib/sales-analysis";
import { PriceCells, priceHeaders } from "./InvoicePrices";

const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
function amount(value: StockRow[string]) {
  return String(value ?? "").trim() && Number.isFinite(Number(value)) ? format.format(Number(value)) : "—";
}

export default function StockComparison({ rows, branch, pricesFor, stale, partial }: {
  rows: StockRow[]; branch: string; pricesFor: (row: StockRow) => ItemPrices | undefined;
  stale: Set<StockRow>; partial: boolean;
}) {
  const [limit, setLimit] = useState(5);
  const items = compareStock(rows, itemUnit);
  return <section className="stock-comparison" aria-label="مقارنة الفروع">
    <h2>مقارنة الفروع والمستودعات</h2>
    {items.slice(0, limit).map(item => <article key={item.key}>
      <header>
        <div><h3>{item.name}</h3><span>كود الصنف <bdi>{item.code}</bdi></span></div>
        <div>
          <span>{partial ? "إجمالي جزئي" : "إجمالي الرصيد"} · عدد الفروع {item.balances.length}</span>
          <strong><bdi>{amount(item.quantity)}</bdi> {item.unit}</strong>
          <span><bdi>{amount(item.value)}</bdi> د.ل</span>
        </div>
      </header>
      <div className="bi-table report-responsive">
        <table aria-label={String(item.name) + " · " + item.code}>
          <thead><tr><th>الفرع والمستودع</th><th>الكمية ({item.unit})</th><th>قيمة الرصيد د.ل</th>
            {priceHeaders.map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{item.balances.map(({ id, entries, quantity, value }) => {
            const first = entries[0];
            const old = entries.some(row => stale.has(row));
            return <tr key={id} className={old ? "unsold" : undefined}>
              <td data-label="الفرع"><div>
                <strong>{first._branch || branch}</strong>
                {first.item_name && first.item_name !== item.name ? <small>{first.item_name}</small> : null}
                {old && <small className="unsold-label">راكد لأكثر من 120 يوماً</small>}
                {entries.map((row, index) => <small key={index}>{row.warehouse || "مستودع غير محدد"}
                  {entries.length > 1 && <> · <bdi>{amount(row.bal_qty)}</bdi> {item.unit}</>}</small>)}
              </div></td>
              <td data-label="الكمية"><strong><bdi>{amount(quantity)}</bdi> {item.unit}</strong></td>
              <td data-label="قيمة الرصيد د.ل"><bdi>{amount(value)}</bdi></td>
              <PriceCells prices={pricesFor(first)} />
            </tr>;
          })}</tbody>
        </table>
      </div>
    </article>)}
    {items.length > limit && <button type="button" onClick={() => setLimit(limit + 5)}>
      عرض المزيد من الأصناف ({items.length - limit})</button>}
  </section>;
}
