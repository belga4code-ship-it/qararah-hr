import { useState } from "react";
import { change, type Entry, type Row } from "@/lib/sales-command";
const formatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export const number = (n: number) => formatter.format(n);
export const percent = (n: number) => (n > 0 ? "+" : "") + number(n) + "%";
export function Trend({ series }: { series: { day: string; now: number; before: number | null }[] }) {
  const [index, pick] = useState<number>();
  const i = Math.min(index ?? series.length - 1, series.length - 1);
  const point = series[i];
  const values = series.flatMap((p) => [p.now, p.before ?? 0]);
  const min = Math.min(0, ...values),
    max = Math.max(0, ...values);
  const x = (j: number) => (series.length === 1 ? 300 : 8 + (j / (series.length - 1)) * 584);
  const y = (v: number) => 150 - ((v - min) / (max - min || 1)) * 138;
  const line = (k: "before" | "now") => series.map((s, j) => x(j) + "," + y(s[k] ?? 0)).join(" ");
  return (
    <div className="sc-trend" dir="ltr">
      <div>
        <bdi>{point.day}</bdi>
        <b>الحالية　{number(point.now)}</b>
        {point.before !== null && <span>السابقة　{number(point.before)}</span>}
      </div>
      <svg
        role="img"
        aria-label="المبيعات اليومية ومقارنة الفترة السابقة"
        viewBox="0 0 600 165"
        preserveAspectRatio="none"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          pick(Math.max(0, Math.round(((e.clientX - box.left) / box.width) * (series.length - 1))));
        }}
      >
        <defs>
          <linearGradient id="sc-shade" x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="#13a993" stopOpacity=".28" />
            <stop offset="1" stopColor="#13a993" stopOpacity=".02" />
          </linearGradient>
        </defs>
        {[12, 58, 104, 150].map((v) => (
          <path key={v} d={"M8 " + v + "h584"} stroke="#e2e9ed" />
        ))}
        <polygon
          points={line("now") + " " + x(series.length - 1) + "," + y(0) + " " + x(0) + "," + y(0)}
          fill="url(#sc-shade)"
        />
        {point.before !== null && (
          <polyline points={line("before")} fill="none" stroke="#9a8cbe" strokeDasharray="6 5" strokeWidth="2" />
        )}
        <polyline points={line("now")} fill="none" stroke="#078871" strokeWidth="3" strokeLinejoin="round" />
        <path d={"M" + x(i) + " 8v146"} stroke="#abc2cf" strokeDasharray="3 3" />
        <circle cx={x(i)} cy={y(point.now)} r="5" fill="#078871" stroke="white" strokeWidth="2" />
        {point.before !== null && <circle cx={x(i)} cy={y(point.before)} r="4" fill="#9a8cbe" />}
      </svg>
      {series.length > 1 && (
        <>
          <input
            type="range"
            aria-label="يوم المقارنة"
            min="0"
            max={series.length - 1}
            value={i}
            onChange={(e) => pick(Number(e.target.value))}
          />
          <div>
            <span>{series[0].day}</span>
            <span>{series.at(-1)?.day}</span>
          </div>
        </>
      )}
    </div>
  );
}
export function Branches({ rows }: { rows: Row[] }) {
  const [mode, set] = useState<"sales" | "profit">("sales");
  const data = rows
    .flatMap((r) => {
      const b = r.report?.bills;
      const value = mode === "sales" ? b?.sales : r.report?.profit;
      if (value == null) return [];
      const delta =
        mode === "sales" && b && b.previous !== null
          ? change(b.sales, b.previous)
          : b && b.sales > 0 && mode === "profit"
            ? (value / b.sales) * 100
            : null;
      return [{ name: r.name, value, delta }];
    })
    .sort((a, b) => b.value - a.value);
  const limit = Math.max(1, ...data.map((e) => Math.abs(e.value)));
  return (
    <>
      <div className="sc-actions">
        <button aria-pressed={mode === "sales"} onClick={() => set("sales")}>
          المبيعات والنمو
        </button>
        <button aria-pressed={mode === "profit"} onClick={() => set("profit")}>
          الربح والهامش
        </button>
      </div>
      {data.map((d) => (
        <div className="sc-bar" key={d.name}>
          <div>
            <b>{d.name}</b>
            <span dir="ltr">
              {number(d.value)}　{d.delta !== null ? percent(d.delta) : "—"}
            </span>
          </div>
          <i>
            <i
              style={{
                width: (Math.abs(d.value) / limit) * 100 + "%",
                background: d.value < 0 ? "#c44e42" : undefined,
              }}
            />
          </i>
        </div>
      ))}
      {!data.length && <p>لا تتوفر قيم للمقارنة</p>}
    </>
  );
}
export function Ranking({ entries, available }: { entries: (Entry & { branch: string })[]; available: boolean }) {
  return (
    <>
      {entries.map((e, i) => (
        <div key={i} className="sc-rank">
          <small>{i + 1}</small>
          <div>
            {e.name}
            <small>{e.branch}</small>
          </div>
          <div>
            <b dir="ltr">{number(e.value)}</b>
            <i>
              <i style={{ width: (e.value / entries[0].value) * 100 + "%" }} />
            </i>
          </div>
        </div>
      ))}
      {!entries.length && <p>{available ? "لا توجد نتائج موجبة في البيانات المتاحة" : "البيانات غير متاحة"}</p>}
    </>
  );
}
