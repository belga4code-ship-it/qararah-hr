"use client";

import { useState } from "react";
import type { StockResult } from "@/lib/erpnext-stock";
import { reportNumber, type CacheInfo } from "../ReportPresentation";

type Branch = { id: string; name: string; configured: boolean };
type Candidate = { item: string; warehouse: string; qty: number; unit: string; target: string };

export default function StockTransferSuggestions({ stock, branches, branch, from, to }: {
  stock: StockResult & { _cache?: CacheInfo }; branches: Branch[]; branch: string; from: string; to: string;
}) {
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function analyze() {
    setBusy(true); setMessage(""); setCandidates(null);
    const targets = branches.filter(b => b.configured && b.id !== branch);
    const found: Candidate[] = [];
    const failed: string[] = [];
    for (const target of targets) {
      try {
        const query = new URLSearchParams({ branch: target.id, from, to, mode: "velocity" });
        const response = await fetch("/api/qararah365/stock?" + query, { cache: "no-store" });
        const body = await response.json();
        if (!response.ok || body._cache?.stale || !Array.isArray(body.rows)) throw new Error();
        const sold = new Set(body.rows.filter((r: { entity: unknown; total: unknown }) => Number(r.total) > 0).map((r: { entity: unknown }) => String(r.entity)));
        for (const row of stock.rows) {
          if (row.item_code && sold.has(String(row.item_code)) && Number(row.bal_qty) > 0 &&
              row.in_qty != null && row.out_qty != null && !Number(row.in_qty) && !Number(row.out_qty))
            found.push({ item: String(row.item_code), warehouse: String(row.warehouse || "غير محدد"),
              qty: Number(row.bal_qty), unit: String(row.stock_uom || ""), target: target.name });
        }
      } catch { failed.push(target.name); }
    }
    setCandidates(found);
    setMessage(!targets.length ? "لا توجد فروع أخرى مهيأة للمقارنة." : failed.length ? "تعذر تحديث " + failed.join("، ") + "." : "");
    setBusy(false);
  }
  return <section className="report-profit-chart">
    <h2>مرشحات نقل المخزون</h2>
    <p>أصناف لها رصيد دون حركة في المستودع المحدد ولها مبيعات في فرع آخر خلال الفترة.</p>
    {stock._cache?.stale && <p className="bi-error">حدّث رصيد المصدر قبل المقارنة.</p>}
    <div className="bi-tools"><button disabled={busy || stock._cache?.stale} onClick={() => void analyze()}>{busy ? "جارٍ المقارنة…" : "مقارنة الفروع"}</button></div>
    {message && <p role="status">{message}</p>}
    {candidates && <><p>{reportNumber(candidates.length)} مرشحاً. تظهر أول 50 نتيجة.</p>
      <div className="bi-table report-responsive"><table><thead><tr><th>الصنف</th><th>المستودع</th><th>الرصيد</th><th>الفرع المقترح</th></tr></thead>
        <tbody>{candidates.slice(0, 50).map((c, i) => <tr key={i}><td data-label="الصنف">{c.item}</td><td data-label="المستودع">{c.warehouse}</td>
          <td data-label="الرصيد">{reportNumber(c.qty)} {c.unit}</td><td data-label="الفرع المقترح">{c.target}</td></tr>)}</tbody></table></div>
      <p>تحتاج مراجعة رصيد الفرع المستهدف والوحدة وتكلفة النقل قبل اتخاذ القرار.</p></>}
  </section>;
}
