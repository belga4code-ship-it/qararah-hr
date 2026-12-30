import { useEffect, useRef, useState } from "react";
import { days, shift, type Range } from "@/lib/sales-command";
import { movementHeaders, type Line } from "@/lib/command-details";
import { download, type Sheet } from "./export";

export const yearToDate = (date: string) => ({ from: date.slice(0, 4) + "-01-01", to: date });
export function DebtDates({ today, apply }: { today: string; apply: (r: Range) => void }) {
  const [draft, set] = useState(yearToDate(today));
  const year = draft.from.slice(0, 4);
  const last = year === today.slice(0, 4) ? today : year + "-12-31";
  return (
    <div className="sc-debt-period">
      <label>
        السنة
        <select
          value={year}
          onChange={(e) => {
            const y = e.target.value;
            set(yearToDate(y === today.slice(0, 4) ? today : y + "-12-31"));
          }}
        >
          {Array.from({ length: Number(today.slice(0, 4)) - 1899 }, (_, i) => Number(today.slice(0, 4)) - i).map(
            (y) => (
              <option key={y}>{y}</option>
            ),
          )}
        </select>
      </label>
      {(["from", "to"] as const).map((k) => (
        <label key={k}>
          {k === "from" ? "من" : "إلى"}
          <input
            type="date"
            value={draft[k]}
            min={year + "-01-01"}
            max={last}
            onChange={(e) => set({ ...draft, [k]: e.target.value })}
          />
        </label>
      ))}
      <button
        disabled={
          !draft.from ||
          !draft.to ||
          draft.from > draft.to ||
          draft.to > today ||
          draft.from.slice(0, 4) !== draft.to.slice(0, 4) ||
          year < "1900"
        }
        onClick={() => apply(draft)}
      >
        عرض الفترة
      </button>
    </div>
  );
}
export function debtMetrics(rows: Line[], total: number) {
  function sum(k: "opening" | "purchases" | "receipts") {
    if (rows.some((row) => row.debt?.[k] == null)) return null;
    return rows.reduce((s, row) => s + row.debt![k]!, 0);
  }
  const start = sum("opening");
  return [
    ["المديونية بنهاية الفترة", total],
    ["دين أول السنة", start],
    ["مشتريات الفترة", sum("purchases")],
    ["المقبوض خلال الفترة", sum("receipts")],
    ["تغيّر الدين من أول السنة", start == null ? null : total - start],
    ["حسابات مدينة", rows.length],
  ] as const;
}

export type Customer = {
  branch: string;
  branchName: string;
  name: string;
  code: string;
  balance: number;
  opening: number | null;
  receipts: number | null;
  purchases: number | null;
};
type Cells = Line["cells"];
const fmt = (n: Cells[number]) =>
  typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 3 }) : (n ?? "—");
export function CustomerHistory({
  customer,
  range,
  unit,
  close,
}: {
  customer: Customer;
  range: Range;
  unit: string;
  close: () => void;
}) {
  const [rows, setRows] = useState<Record<string, Cells | null>>({});
  const [attempt, retry] = useState({ month: "" });
  const [error, fail] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const { from, to } = range;
  const months = [...new Set(days(range).map((d) => d.slice(0, 7)))];
  const { branch, code } = customer;
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    const controller = new AbortController();
    async function run() {
      let date = from;
      while (date <= to && !controller.signal.aborted) {
        const month = date.slice(0, 7);
        const end =
          month === to.slice(0, 7)
            ? to
            : new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
        if (!attempt.month || attempt.month === month) {
          let cells: Cells | null = null;
          try {
            const q = new URLSearchParams({ branch, kind: "debts", customer: code, from: date, to: end });
            const res = await fetch("/api/qararah365/command/details?" + q, {
              cache: "no-store",
              signal: controller.signal,
            });
            if (!res.ok) throw Error();
            const data = await res.json();
            if (data.currency !== unit || data.rows[0].cells[0] !== month) throw Error();
            cells = data.rows[0].cells;
          } catch {
            /* Keep missing months distinct from zero activity. */
          }
          if (!controller.signal.aborted) setRows((old) => ({ ...old, [month]: cells }));
        }
        date = shift(end, 1);
      }
    }
    void run();
    return () => controller.abort();
  }, [branch, code, from, to, unit, attempt]);
  const busy = months.some((m) => rows[m] === undefined);
  const complete = months.every((m) => !!rows[m]);
  const sheet: Sheet = {
    name: "الحركة الشهرية",
    headers: movementHeaders,
    rows: months.map((m) => rows[m] ?? [m, ...Array(7).fill(null)]),
  };
  const mismatch =
    complete &&
    ((from.endsWith("-01-01") &&
      customer.opening != null &&
      Math.abs(Math.max(0, Number(sheet.rows[0][1])) - customer.opening) > 0.005) ||
      Math.abs(Number(sheet.rows.at(-1)![7]) - customer.balance) > 0.005 ||
      sheet.rows.some((r, i) => i > 0 && Math.abs(Number(r[1]) - Number(sheet.rows[i - 1][7])) > 0.005) ||
      [customer.purchases, customer.receipts].some(
        (v, i) => v != null && Math.abs(sheet.rows.reduce((sum, r) => sum + Number(r[i + 2]), 0) - v) > 0.005,
      ));
  return (
    <section ref={ref} className="sc-bill">
      <div className="sc-actions">
        <h3>
          حركة {customer.name} · {customer.branchName} · <bdi>{code}</bdi>
        </h3>
        <button onClick={close}>إغلاق الحركة ×</button>
      </div>
      <p>
        من <bdi>{from}</bdi> إلى <bdi>{to}</bdi> · {unit} · الرصيد السالب دائن. تسويات وأخرى هي فرق المطابقة بعد
        احتساب المرتجعات والسداد الدفتري. المقبوض للمقارنة ويُخصم السداد الدفتري مرة واحدة.
      </p>
      <div className="sc-detail-table">
        <table>
          <thead>
            <tr>
              {movementHeaders.map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => (
              <tr key={m}>
                <th scope="row">
                  <bdi>{m}</bdi>
                </th>
                {rows[m] ? (
                  rows[m]!.slice(1).map((v, i) => (
                    <td key={i}>
                      <bdi>{fmt(v)}</bdi>
                    </td>
                  ))
                ) : (
                  <td colSpan={7}>
                    {rows[m] === null ? (
                      <button
                        disabled={busy}
                        onClick={() => {
                          setRows((old) => {
                            const copy = { ...old };
                            delete copy[m];
                            return copy;
                          });
                          retry({ month: m });
                        }}
                      >
                        تعذّر تحميل الشهر · إعادة المحاولة
                      </button>
                    ) : (
                      "جارٍ التحميل…"
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {mismatch && <aside>توجد فروق بين الأشهر أو مع الملخص. حدّث التفاصيل وراجع الكشف قبل الاعتماد.</aside>}
      {complete &&
        !mismatch &&
        (["xlsx", "pdf"] as const).map((k) => (
          <button
            key={k}
            onClick={() => {
              fail(false);
              void download(k, [sheet], range, customer.branchName + " · " + unit, "حركة " + customer.name).catch(
                () => fail(true),
              );
            }}
          >
            {k === "pdf" ? "PDF" : "Excel"} الحركة
          </button>
        ))}
      {error && <p role="alert">تعذّر التصدير.</p>}
    </section>
  );
}
