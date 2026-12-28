import { useEffect, useState } from "react";
import { shift, type Debtor, type Range } from "@/lib/sales-command";
import type { DetailResult } from "@/lib/command-details";
import { number } from "./Visuals";

type Props = {
  debtor: Debtor & { branchId: string; branch: string };
  currency: string;
  range: Range;
  rank: number;
  changed: boolean;
};
const monthLabel = new Intl.DateTimeFormat("ar-EG-u-nu-latn", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const money = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
type Month = { month: string; count: number; value: number };

function History({ debtor, currency, range }: Pick<Props, "debtor" | "currency" | "range">) {
  const [months, setMonths] = useState<Month[]>([]);
  const [request, setRequest] = useState<Range>({ from: range.from, to: range.to });
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const { branchId, customerCode } = debtor;
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const params = new URLSearchParams({
          branch: branchId,
          customer: customerCode,
          kind: "payments",
          ...request,
        });
        const response = await fetch("/api/qararah365/command/details?" + params, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw Error();
        const data: DetailResult = await response.json();
        if (data.currency !== currency || !data.rows.length) throw Error();
        const added = data.rows.map(({ cells, value }) => ({
          month: String(cells[0]),
          count: Number(cells[1]),
          value,
        }));
        if (controller.signal.aborted) return;
        setMonths((previous) => {
          const byMonth = new Map(previous.map((m) => [m.month, m]));
          for (const m of added) {
            const old = byMonth.get(m.month);
            byMonth.set(m.month, {
              month: m.month,
              count: (old?.count ?? 0) + m.count,
              value: (old?.value ?? 0) + m.value,
            });
          }
          return Array.from(byMonth.values());
        });
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) setStatus("failed");
      }
    }
    void read();
    return () => controller.abort();
  }, [request, branchId, customerCode, currency]);

  const from =
    months.length > 1 && months.at(-1)!.month < range.from.slice(0, 7) ? months.at(-1)!.month + "-01" : range.from;
  // Fill any missing days at the start of a partial month along with the preceding month.
  const earlier = shift(from.slice(0, 8) + "01", -1).slice(0, 8) + "01";
  function load(next: Range) {
    setStatus("loading");
    setRequest(next);
  }
  return (
    <section className="sc-monthly" aria-label="سندات القبض الشهرية">
      <b>سندات القبض المعتمدة · {currency}</b>
      {months.length > 0 && (
        <>
          <small>
            من <bdi>{from}</bdi> إلى <bdi>{range.to}</bdi>
          </small>
          <table>
            <thead>
              <tr>
                <th>الشهر</th>
                <th>السندات</th>
                <th>إجمالي القبض</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m.month}>
                  <th scope="row">{monthLabel.format(new Date(m.month + "-01"))}</th>
                  <td>{m.count}</td>
                  <td dir="ltr">{money.format(m.value)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>المجموع</th>
                <td>{months.reduce((s, m) => s + m.count, 0)}</td>
                <td dir="ltr">{money.format(months.reduce((s, m) => s + m.value, 0))}</td>
              </tr>
            </tfoot>
          </table>
        </>
      )}
      {status === "loading" && <p role="status">جارٍ جلب سندات القبض…</p>}
      {status === "failed" && (
        <p role="alert">
          تعذّر جلب السندات. <button onClick={() => load({ ...request })}>إعادة المحاولة</button>
        </p>
      )}
      {status === "ready" && earlier >= "1900-01-01" && (
        <button onClick={() => load({ from: earlier, to: shift(from, -1) })}>
          تحميل الشهر السابق · {monthLabel.format(new Date(earlier))}
        </button>
      )}
    </section>
  );
}

export default function MonthlyReceipts({ debtor, currency, range, rank, changed }: Props) {
  const [open, toggle] = useState(false);
  return (
    <>
      <div>
        <button
          className="sc-customer"
          disabled={changed}
          aria-expanded={open && !changed}
          onClick={() => toggle(!open)}
        >
          {rank}. {debtor.name} · {debtor.branch} {open && !changed ? "▴" : "▾"}
        </button>
        <strong dir="ltr">{number(debtor.balance)}</strong>
      </div>
      {open && !changed && <History debtor={debtor} range={range} currency={currency} />}
    </>
  );
}
