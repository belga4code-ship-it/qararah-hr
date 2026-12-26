"use client";
import { useEffect, useState } from "react";
import {
  period,
  presets,
  previous,
  days,
  change,
  totals,
  type Branch,
  type Row,
  type Entry,
  type Report,
  type Range,
} from "@/lib/sales-command";
import { Trend, Branches, Ranking, number, percent } from "./Visuals";
import { download, type Sheet } from "./export";

const missing: Report = {
  currency: null,
  bills: null,
  payments: null,
  items: null,
  profit: null,
  debts: null,
  stock: null,
};
type Query = Range & { id: string };
function useReports(branches: Branch[], query: Query) {
  const [state, set] = useState<{ query: Query; rows: Row[]; done: number }>();
  const targets = branches.filter((b) => query.id === "all" || b.id === query.id);
  const count = targets.filter((b) => b.configured).length * 2;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const rows: Row[] = branches.filter((b) => query.id === "all" || b.id === query.id).map((b) => ({ ...b }));
    let done = 0;
    // Limit ERP load and prioritize sales before the heavier financial reports.
    const tasks = (["sales", "analysis"] as const).flatMap((part) =>
      rows.filter((b) => b.configured).map((row) => ({ row, part })),
    );
    async function worker() {
      while (!signal.aborted) {
        const job = tasks.shift();
        if (!job) return;
        const { part, row } = job;
        try {
          const params = new URLSearchParams({ part, branch: row.id, from: query.from, to: query.to });
          const response = await fetch("/api/qararah365/command?" + params, {
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(245000)]),
          });
          if (!response.ok) throw Error();
          const result = await response.json();
          const existing = row.report?.currency;
          if (existing && result.currency && existing !== result.currency) throw Error();
          row.report = { ...missing, ...row.report, ...result, currency: existing || result.currency };
        } catch {
          row.failed = true;
        }
        if (!signal.aborted) set({ query, rows: rows.map((r) => ({ ...r })), done: ++done });
      }
    }
    void worker();
    void worker();
    return () => controller.abort();
  }, [branches, query]);
  const done = state?.query === query ? state.done : 0;
  return { rows: state?.query === query ? state.rows : (targets as Row[]), done, count, busy: done < count };
}

function features(rows: Row[], field: "items" | "buyers" | "lost" | "late") {
  return rows
    .flatMap(({ name, report: r }) => {
      const list: Entry[] | null | undefined =
        field === "items" ? r?.items : field === "late" ? r?.debts?.late : r?.bills?.[field];
      return (list || []).map((item) => ({ ...item, branch: name }));
    })
    .sort((a, b) => b.value - a.value)
    .slice(0, 5);
}
const keyOf = (r: Row) => r.report?.currency || r.id;
function status(row: Row) {
  const r = row.report;
  if (!row.configured) return "غير مهيأ";
  if (!r) return row.failed ? "فشل الاتصال" : "بانتظار البيانات";
  const gaps = [
    !r.currency && "العملة",
    !r.bills && "الفواتير",
    r.bills && r.bills.previous === null && "المقارنة",
    r.payments === null && "التحصيل",
    !r.items && "الأصناف",
    r.profit === null && "الربح",
    !r.debts && "الديون",
    r.debts && !r.debts.late && "أعمار الديون",
    !r.stock && "المخزون",
  ].filter(Boolean);
  return gaps.length ? "ينقصه " + gaps.join("، ") : "مكتمل";
}

export default function Dashboard({ branches, today }: { branches: Branch[]; today: string }) {
  const [preset, setPreset] = useState(3);
  const [query, run] = useState<Query>({ id: "all", ...period(3, today) });
  const [draft, edit] = useState(query);
  const [currency, select] = useState("");
  const [error, warn] = useState("");
  const [exporting, setExporting] = useState(false);
  const { rows, busy, done, count } = useReports(branches, query);
  const ready = rows.filter((r) => r.report);
  const currencies = [...new Set(ready.map(keyOf))].sort();
  const active = currencies.includes(currency) ? currency : currencies.includes("LYD") ? "LYD" : currencies[0];
  const scope = ready.filter((r) => keyOf(r) === active);
  const unit = scope[0]?.report?.currency || "عملة غير مؤكدة";
  const reports = scope.map((r) => r.report!);
  const t = totals(reports);
  const prior = previous(query);
  const dates = days(query),
    old = days(prior);
  const paired = reports.flatMap((r) => (r.bills?.priorDaily ? [r.bills] : []));
  const current = reports.flatMap((r) => (r.bills ? [r.bills] : []));
  const trend = paired.length ? paired : current;
  const series = dates.map((day, i) => ({
    day,
    now: trend.reduce((s, b) => s + b.daily[day], 0),
    before: paired.length ? paired.reduce((s, b) => s + b.priorDaily![old[i]], 0) : null,
  }));
  const notes = scope.flatMap(({ name, report: r }) => {
    const b = r?.bills;
    const delta = b && b.previous !== null ? change(b.sales, b.previous) : null;
    return [
      ...(delta !== null && delta < 0
        ? [`${name} · انخفضت المبيعات بنسبة ${number(-delta)}%. راجع الأصناف والعملاء المتراجعين.`]
        : []),
      ...(r?.profit != null && r.profit < 0
        ? [`${name} · صافي خسارة ${number(-r.profit)} ${unit}. راجع المصروفات وتكلفة البيع.`]
        : []),
      ...(r?.stock?.short.length
        ? [`${name} · راجع إعادة طلب أصناف بيعت ونفدت حسب تقرير ${r.stock.date} — ${r.stock.short.join("، ")}`]
        : []),
      ...(r?.debts?.otherCurrencies ? [`${name} · أرصدة بعملات أخرى مستبعدة من المديونيات.`] : []),
    ];
  });
  const lists = [
    { title: "أعلى العملاء شراءً", rows: features(scope, "buyers"), available: !!current.length },
    { title: "أعلى الأصناف مبيعًا", rows: features(scope, "items"), available: reports.some((r) => r.items) },
    { title: "عملاء لم يكرروا الشراء", rows: features(scope, "lost"), available: !!paired.length },
    {
      title: "أكبر المديونيات المتأخرة",
      rows: features(scope, "late"),
      available: reports.some((r) => r.debts?.late),
    },
  ];
  const metrics: { label: string; count: number; value: number | null; suffix?: string }[] = [
    { label: "صافي المبيعات", ...t.sales },
    { label: "صافي الربح", ...t.profit },
    { label: "هامش الربح", ...t.margin, suffix: "%" },
    { label: "التحصيل", ...t.payments },
    { label: "المديونيات", ...t.debts },
    { label: "متوسط الفاتورة", ...t.average },
    { label: "الفواتير", ...t.invoices, suffix: "" },
    { label: "العملاء حسب الفرع", ...t.customers, suffix: "" },
    { label: "المخزون الراكد", ...t.stagnant },
  ];
  const title = (query.id === "all" ? "جميع الفروع" : rows[0]?.name) + " · " + unit;
  const valid =
    draft.from &&
    draft.to &&
    draft.from <= draft.to &&
    draft.to <= today &&
    draft.from >= "1900-01-01" &&
    Date.parse(draft.to) - Date.parse(draft.from) <= 365 * 86400000;
  async function save(kind: "pdf" | "xlsx") {
    warn("");
    setExporting(true);
    try {
      const sheets: Sheet[] = [
        {
          name: "المؤشرات",
          headers: ["المؤشر", "القيمة", "الوحدة", "عدد الفروع"],
          rows: [
            ...metrics.map((m) => [m.label, m.value, m.suffix ?? unit, m.count]),
            ["نمو المبيعات", t.growth, "%", t.pairs],
          ],
        },
        {
          name: "الفروع",
          headers: ["الفرع", "المبيعات", "السابقة", "الربح", "التحصيل", "الديون"],
          rows: scope.map(({ name, report: r }) => [
            name,
            r?.bills?.sales ?? null,
            r?.bills?.previous ?? null,
            r?.profit ?? null,
            r?.payments ?? null,
            r?.debts?.total ?? null,
          ]),
        },
        { name: "المتابعة", headers: ["التوصيات"], rows: notes.map((n) => [n]) },
        ...lists.map((l) => ({
          name: l.title,
          headers: ["الاسم", "الفرع", "القيمة"],
          rows: l.rows.map((r) => [r.name, r.branch, r.value]),
        })),
        {
          name: "حالة المصادر",
          headers: ["الفرع", "العملة", "المخزون بتاريخ", "التغطية"],
          rows: rows.map((r) => [r.name, r.report?.currency ?? null, r.report?.stock?.date ?? null, status(r)]),
        },
        {
          name: "المبيعات اليومية",
          headers: ["اليوم", "المبيعات", "اليوم المقابل", "السابقة"],
          rows: series.map((s, i) => [s.day, trend.length ? s.now : null, old[i], s.before]),
        },
      ];
      await download(
        kind,
        sheets,
        query,
        title + " · " + scope.length + " من " + rows.length + " · المقارنة " + paired.length + " فروع",
      );
    } catch {
      warn("تعذر تصدير الملف. أعد المحاولة.");
    } finally {
      setExporting(false);
    }
  }
  return (
    <div className="sc" dir="rtl">
      <header>
        <div>
          <small>قرارة 365　/　الأداء التجاري</small>
          <h1>مركز قيادة المبيعات</h1>
        </div>
        <div className="sc-actions">
          {(["xlsx", "pdf"] as const).map((k) => (
            <button key={k} disabled={busy || !ready.length || exporting} onClick={() => save(k)}>
              ↓ {k === "pdf" ? "PDF" : "Excel"}
            </button>
          ))}
        </div>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) {
            run({ ...draft });
            select("");
            warn("");
          }
        }}
      >
        <label>
          نطاق العرض
          <select value={draft.id} onChange={(e) => edit({ ...draft, id: e.target.value })}>
            <option value="all">جميع الفروع</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id} disabled={!b.configured}>
                {b.name}
                {!b.configured ? " · غير مهيأ" : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          الفترة
          <select
            value={preset}
            onChange={(e) => {
              const n = Number(e.target.value);
              setPreset(n);
              if (n !== 5) edit({ ...draft, ...period(n, today) });
            }}
          >
            {presets.map((p, i) => (
              <option value={i} key={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
        {(["from", "to"] as const).map((k) => (
          <label key={k}>
            {k === "from" ? "من" : "إلى"}
            <input
              required
              type="date"
              max={today}
              value={draft[k]}
              onChange={(e) => {
                setPreset(5);
                edit({ ...draft, [k]: e.target.value });
              }}
            />
          </label>
        ))}
        <button
          disabled={
            !valid || (busy && draft.id === query.id && draft.from === query.from && draft.to === query.to)
          }
        >
          تحديث التقرير ↻
        </button>
      </form>
      {!valid && <p role="alert">اختر فترة مرتبة لا تتجاوز 366 يومًا وتنتهي اليوم أو قبله.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="sc-status" aria-live="polite">
        <strong>
          {title} ·
          <bdi>
            {query.from} — {query.to}
          </bdi>
        </strong>
        <span>
          {busy
            ? "جارٍ التحميل " + done + " / " + count
            : "بيانات المبيعات متاحة لـ " + current.length + " من " + rows.length + " فروع"}
        </span>
      </div>
      {busy && <progress value={done} max={count} />}
      {currencies.length > 1 && (
        <div className="sc-actions">
          عرض منفصل لكل عملة{" "}
          {currencies.map((c) => (
            <button key={c} aria-pressed={active === c} onClick={() => select(c)}>
              {rows.find((r) => r.id === c)?.name || c}
            </button>
          ))}
        </div>
      )}
      {!busy && rows.some((r) => status(r) !== "مكتمل") && (
        <aside>
          التغطية جزئية. الأرقام تشمل المصادر المتاحة فقط. <a href="#sc-sources">راجع حالة الفروع</a>
        </aside>
      )}
      <section className="sc-kpis">
        {metrics.map((m, i) => (
          <article key={m.label}>
            <div>
              {m.label}
              <small>
                <bdi dir="ltr">
                  {m.count} / {rows.length}
                </bdi>
              </small>
            </div>
            <strong dir="ltr">{m.value === null ? "—" : number(m.value) + (m.suffix || "")}</strong>
            {i === 0 && t.growth !== null && (
              <small>
                <bdi dir="ltr">{percent(t.growth)}</bdi> مقارنة بالفترة السابقة · {t.pairs} فروع
              </small>
            )}
          </article>
        ))}
      </section>
      <div className="sc-grid">
        <article>
          <h2>حركة المبيعات اليومية</h2>
          <p>
            المقارنة مع{" "}
            <bdi>
              {prior.from} — {prior.to}
            </bdi>{" "}
            · {paired.length ? paired.length + " فروع مشتركة" : "الفترة الحالية فقط"}
          </p>
          {trend.length ? (
            <Trend series={series} />
          ) : (
            <p>{busy ? "جارٍ جلب الفواتير…" : "تعذر جلب بيانات الفواتير"}</p>
          )}
        </article>
        <article>
          <h2>أداء الفروع</h2>
          <Branches rows={scope} />
        </article>
        {lists.map((list, i) => (
          <article key={list.title}>
            <h2>{list.title}</h2>
            <p>
              {
                [
                  "صافي مشتريات العميل في كل فرع",
                  "قيمة المبيعات حسب الصنف والفرع",
                  "قيمة مشتريات الفترة السابقة في نفس الفرع",
                  "أرصدة متأخرة حسب تاريخ الاستحقاق",
                ][i]
              }
            </p>
            <Ranking entries={list.rows} available={list.available} />
          </article>
        ))}
      </div>
      <article>
        <h2>أولويات المتابعة</h2>
        {notes.map((n) => (
          <p key={n}>{n}</p>
        ))}
        {!notes.length && <p>لا توجد تنبيهات إضافية من المصادر المتاحة.</p>}
      </article>
      <article id="sc-sources">
        <h2>حالة الفروع ومصادر البيانات</h2>
        {rows.map((r) => (
          <div className="sc-source" key={r.id}>
            <b>{r.name}</b>
            <span>{busy && r.configured ? "قيد التحديث" : status(r)}</span>
            <small>
              {r.report?.currency} {r.report?.stock && "· مخزون " + r.report.stock.date}
            </small>
          </div>
        ))}
        <p>
          المبيعات من الفواتير المعتمدة بعد المرتجعات وقبل الضريبة. العدد والمتوسط يستبعدان إشعارات الإرجاع. يُحسب
          العميل مرة لكل فرع. التحصيل من سندات قبض العملاء بعملة الشركة. الديون أرصدة مدينة بنهاية الفترة بعملة
          الشركة فقط.
        </p>
        <p>
          صافي الربح من قائمة الأرباح والخسائر. الهامش والمقارنة يشملان الفروع ذات البيانات المتطابقة فقط. الراكد
          من أحدث تحليل مخزون معتمد لكل فرع حتى نهاية الفترة. يبدأ الأسبوع يوم السبت بتوقيت طرابلس.
        </p>
      </article>
    </div>
  );
}
