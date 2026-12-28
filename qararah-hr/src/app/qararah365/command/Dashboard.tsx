"use client";
import { useEffect, useState } from "react";
import {
  period,
  presets,
  previous,
  days,
  change,
  totals,
  missingSources,
  completeReport,
  topDebtors,
  selectedBranches,
  type Branch,
  type Row,
  type Entry,
  type Report,
  type Range,
} from "@/lib/sales-command";
import MonthlyReceipts from "./MonthlyReceipts";
import Details from "./Details";
import type { DetailKind } from "@/lib/command-details";
import { Trend, Branches, Ranking, number, percent } from "./Visuals";
import { download, type Sheet } from "./export";
import { BranchChoices, useSavedBranches, saveBranches } from "../BranchChoices";

const missing: Report = {
  currency: null,
  bills: null,
  payments: null,
  items: null,
  profit: null,
  debts: null,
  stock: null,
};
type Query = Range & { ids: string[] };
function useReports(branches: Branch[], query: Query) {
  const [state, set] = useState<{
    query: Query;
    rows: Row[];
    done: number;
    count: number;
    pending: Set<string>;
    attempted: Set<string>;
    retry: (id?: string) => void;
  }>();
  const targets = selectedBranches(branches, query.ids);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const rows: Row[] = selectedBranches(branches, query.ids).map((b) => ({ ...b }));
    const attempted = new Set<string>();
    const pending = new Map<string, number>();
    let done = 0,
      count = 0,
      active = 0;
    type Task = { row: Row; part: "sales" | "analysis"; fields?: string };
    const tasks: Task[] = [];
    function publish() {
      if (!signal.aborted)
        set({
          query,
          rows: rows.map((r) => ({ ...r })),
          done,
          count,
          pending: new Set(pending.keys()),
          attempted: new Set(attempted),
          retry,
        });
    }
    function enqueue(targets: Row[], again: boolean) {
      for (const part of ["sales", "analysis"] as const) {
        for (const row of targets) {
          const gaps = missingSources(row.report)[part];
          if (!gaps.length) continue;
          const r = row.report;
          const fields =
            part === "analysis" && again && r?.currency
              ? [
                  !r.items && "items",
                  r.profit === null && "profit",
                  (!r.debts || r.debts.purchaseFailed || r.debts.paymentFailed) && "debts",
                  !r.stock && "stock",
                ]
                  .filter(Boolean)
                  .join(",")
              : undefined;
          tasks.push({ row, part, fields });
          pending.set(row.id, (pending.get(row.id) ?? 0) + 1);
          count++;
        }
      }
    }
    function retry(id?: string) {
      if (signal.aborted) return;
      const eligible = rows.filter(
        (r) => r.configured && (!id || r.id === id) && !pending.has(r.id) && status(r) !== "مكتمل",
      );
      if (!eligible.length) return;
      if (!active && !tasks.length) done = count = 0;
      eligible.forEach((r) => attempted.add(r.id));
      enqueue(eligible, true);
      publish();
      pump();
    }
    async function load({ row, part, fields }: Task) {
      try {
        const params = new URLSearchParams({ part, branch: row.id, from: query.from, to: query.to });
        if (fields) params.set("fields", fields);
        const response = await fetch("/api/qararah365/command?" + params, {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(245000)]),
        });
        if (!response.ok) throw Error();
        const incoming = await response.json();
        row.report = completeReport(row.report ?? missing, incoming);
        row.failed = false;
      } catch {
        row.failed = true;
      }
      if (signal.aborted) return;
      const left = pending.get(row.id)! - 1;
      if (left) pending.set(row.id, left);
      else pending.delete(row.id);
      done++;
      active--;
      publish();
      pump();
    }
    function pump() {
      while (!signal.aborted && active < 2 && tasks.length) {
        active++;
        void load(tasks.shift()!);
      }
    }
    enqueue(
      rows.filter((r) => r.configured),
      false,
    );
    pump();
    return () => controller.abort();
  }, [branches, query]);
  const snapshot = state?.query === query ? state : undefined;
  const pending = snapshot?.pending ?? new Set(targets.filter((b) => b.configured).map((b) => b.id));
  return {
    rows: snapshot?.rows ?? (targets as Row[]),
    done: snapshot?.done ?? 0,
    count: snapshot?.count ?? pending.size * 2,
    busy: pending.size > 0,
    pending,
    attempted: snapshot?.attempted,
    retry: snapshot?.retry,
  };
}

function features(rows: Row[], field: "items" | "buyers" | "lost") {
  return rows
    .flatMap(({ name, report: r }) => {
      const list: Entry[] | null | undefined = field === "items" ? r?.items : r?.bills?.[field];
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
  const { sales, analysis } = missingSources(r);
  const gaps = [...sales, ...analysis];
  return gaps.length ? "ينقصه " + gaps.join("، ") : "مكتمل";
}

type Props = { branches: Branch[]; today: string; userId: string };
const debtTitle = "أعلى 10 عملاء مديونية";
const debtLabel = "مديونية الزبائن الفعلية";
const separate = [
  { key: "internal", label: "التعاملات الداخلية بين الفروع" },
  { key: "advances", label: "السلف الداخلية" },
  { key: "legacy", label: "المديونيات القديمة" },
] as const;
type DebtKind = (typeof separate)[number]["key"];
const debtMoney = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 3 });

const storageKey = (userId: string) => "sales-command.branches." + userId;

export default function Dashboard(props: Props) {
  const ids = useSavedBranches(props.branches, storageKey(props.userId));
  return ids ? <Command {...props} ids={ids} /> : <p>جارٍ تجهيز الفروع…</p>;
}

function Command({ branches, today, userId, ids }: Props & { ids: string[] }) {
  const [preset, setPreset] = useState(3);
  const [query, run] = useState<Query>({ ids, ...period(3, today) });
  const [draft, edit] = useState(query);
  const [currency, select] = useState("");
  const [error, warn] = useState("");
  const [exporting, setExporting] = useState(false);
  const { rows, busy, done, count, pending, attempted, retry } = useReports(branches, query);
  const incomplete = rows.filter((r) => r.configured && !pending.has(r.id) && status(r) !== "مكتمل");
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
  ];
  const [opened, openDebt] = useState<DebtKind | DetailKind>();
  const groups = separate.map(({ key, label }) => {
    const entries = scope
      .flatMap((b) => (b.report?.debts?.breakdown[key] ?? []).map((r) => ({ ...r, branch: b.name })))
      .sort((a, b) => b.debit - a.debit || b.credit - a.credit);
    const count = reports.filter((r) => r.debts?.breakdown).length;
    return {
      key,
      label,
      entries,
      count,
      value: count ? entries.reduce((sum, r) => sum + r.debit, 0) : null,
      credit: count ? entries.reduce((sum, r) => sum + r.credit, 0) : null,
    };
  });
  const currentDebt = groups.find((g) => g.key === opened);
  const metrics: {
    detail?: DetailKind;
    key?: DebtKind;
    label: string;
    count: number;
    value: number | null;
    suffix?: string;
  }[] = [
    { label: "صافي المبيعات", ...t.sales, detail: "sales" },
    { label: "صافي الربح", ...t.profit, detail: "profit" },
    { label: "هامش الربح", ...t.margin, suffix: "%" },
    { label: "التحصيل", ...t.payments, detail: "payments" },
    { label: debtLabel, ...t.debts, detail: "debts" },
    { label: "متوسط الفاتورة", ...t.average },
    { label: "الفواتير", ...t.invoices, suffix: "", detail: "invoices" },
    { label: "العملاء حسب الفرع", ...t.customers, suffix: "" },
    { label: "المخزون الراكد", ...t.stagnant },
    ...groups,
  ];
  const title =
    (query.ids.length === branches.length ? "جميع الفروع" : rows.map((r) => r.name).join("، ")) + " · " + unit;
  const debtors = topDebtors(scope);
  const debtDate = reports.find((r) => r.debts)?.debts?.date || today;
  const changed = draft.ids !== query.ids || draft.from !== query.from || draft.to !== query.to;
  const choose = (ids: string[]) => edit({ ...draft, ids });
  const hasSelection = branches.some((b) => b.configured && draft.ids.includes(b.id));
  const valid =
    draft.from &&
    draft.to &&
    draft.from <= draft.to &&
    draft.to <= today &&
    draft.from >= "1900-01-01" &&
    Date.parse(draft.to) - Date.parse(draft.from) <= 365 * 86400000;
  async function save(kind: "pdf" | "xlsx", detail?: typeof currentDebt) {
    warn("");
    setExporting(true);
    try {
      if (detail) {
        const sheets: Sheet[] = [
          {
            name: "ملخص الفروع",
            headers: ["الفرع", "المدين", "الدائن"],
            rows: scope
              .map((b) => {
                const list = b.report?.debts?.breakdown[detail.key];
                return [
                  b.name,
                  list?.reduce((n, r) => n + r.debit, 0) ?? null,
                  list?.reduce((n, r) => n + r.credit, 0) ?? null,
                ];
              })
              .concat([["الإجمالي المتاح", detail.value, detail.credit]]),
          },
          {
            name: "الأرصدة",
            headers: ["الحساب", "الفرع", "مدين", "دائن"],
            rows: detail.entries.map((r) => [r.name, r.branch, r.debit, r.credit]),
          },
        ];
        await download(
          kind,
          sheets,
          { from: debtDate, to: debtDate },
          title + " · " + detail.count + " من " + rows.length,
          detail.label,
        );
        return;
      }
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
          headers: ["الفرع", "المبيعات", "السابقة", "الربح", "التحصيل", debtLabel],
          rows: scope.map(({ name, report: r }) => [
            name,
            r?.bills?.sales ?? null,
            r?.bills?.previous ?? null,
            r?.profit ?? null,
            r?.payments ?? null,
            r?.debts?.total ?? null,
          ]),
        },
        {
          name: debtTitle,
          headers: ["العميل", "الفرع", "الرصيد في " + debtDate, "آخر سند قبض", "قيمة السند", "أيام منذ القبض"],
          rows: debtors.map((r) => [r.name, r.branch, r.balance, r.lastPayment, r.lastAmount, r.daysSincePayment]),
        },
        {
          name: "آخر شراء لأعلى المدينين",
          headers: ["العميل", "الفرع", "آخر شراء", "قيمة الفاتورة"],
          rows: debtors.map((r) => [r.name, r.branch, r.purchase?.date ?? null, r.purchase?.amount ?? null]),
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
        title +
          " · المديونية في " +
          debtDate +
          " · " +
          scope.length +
          " من " +
          rows.length +
          " · المقارنة " +
          paired.length +
          " فروع",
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
            <button key={k} disabled={changed || busy || !ready.length || exporting} onClick={() => save(k)}>
              ↓ {k === "pdf" ? "PDF" : "Excel"}
            </button>
          ))}
        </div>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && hasSelection) {
            saveBranches(storageKey(userId), branches, draft.ids);
            openDebt(undefined);
            run({ ...draft });
            select("");
            warn("");
          }
        }}
      >
        <BranchChoices branches={branches} ids={draft.ids} choose={choose} />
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
        <button disabled={!valid || !hasSelection || (busy && !changed)}>تحديث التقرير ↻</button>
      </form>
      {!hasSelection ? (
        <p role="alert">حدد فرعًا مهيأً على الأقل.</p>
      ) : (
        changed && <p role="status">اضغط تحديث التقرير لتطبيق الاختيار قبل التصدير.</p>
      )}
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
            <button
              key={c}
              aria-pressed={active === c}
              onClick={() => {
                openDebt(undefined);
                select(c);
              }}
            >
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
            <strong dir="ltr">
              {m.value === null
                ? "—"
                : (m.key || m.label === debtLabel ? debtMoney(m.value) : number(m.value)) + (m.suffix || "")}
            </strong>
            {m.label === debtLabel && <small>حتى {debtDate} · بعد الاستبعادات</small>}
            {m.detail && (
              <div className="sc-detail-action">
                <button
                  aria-expanded={opened === m.detail}
                  disabled={
                    opened !== m.detail && (changed || busy || !scope.length || !scope[0]?.report?.currency)
                  }
                  onClick={() => openDebt(opened === m.detail ? undefined : m.detail)}
                >
                  {opened === m.detail ? "إغلاق" : "عرض التقرير"}
                </button>
              </div>
            )}
            {m.key && (
              <div className="sc-detail-action">
                <small>مدين حتى {debtDate}</small>
                <button
                  aria-expanded={opened === m.key}
                  disabled={!m.count}
                  onClick={() => openDebt(opened === m.key ? undefined : m.key)}
                >
                  {opened === m.key ? "إغلاق" : "عرض التقرير"}
                </button>
              </div>
            )}
            {i === 0 && t.growth !== null && (
              <small>
                <bdi dir="ltr">{percent(t.growth)}</bdi> مقارنة بالفترة السابقة · {t.pairs} فروع
              </small>
            )}
          </article>
        ))}
      </section>
      {opened && opened !== "internal" && opened !== "advances" && opened !== "legacy" && (
        <Details
          key={[opened, unit, ...scope.map((b) => b.id)].join("|")}
          kind={opened}
          outside={rows.filter((r) => !r.report?.currency).map((r) => r.name)}
          scope={scope}
          unit={unit}
          range={opened === "debts" ? { from: debtDate, to: debtDate } : query}
          changed={changed}
          close={() => openDebt(undefined)}
        />
      )}
      {currentDebt && (
        <article className="sc-detail">
          <div className="sc-actions">
            <h2>{currentDebt.label}</h2>
            <div className="sc-actions">
              {(["xlsx", "pdf"] as const).map((k) => (
                <button
                  key={k}
                  disabled={busy || changed || exporting || !currentDebt.count}
                  onClick={() => save(k, currentDebt)}
                >
                  ↓ {k === "pdf" ? "PDF" : "Excel"}
                </button>
              ))}
            </div>
          </div>
          <p>
            {title} · حتى {debtDate} · تغطية {currentDebt.count} من {rows.length}
          </p>
          <b>
            مدين　{currentDebt.value === null ? "—" : debtMoney(currentDebt.value)}　·　دائن　
            {currentDebt.credit === null ? "—" : debtMoney(currentDebt.credit)}
          </b>
          <p>الأرصدة غير الصفرية فقط. يُعرض الدائن منفصلًا عن المديونية.</p>
          {currentDebt.entries.length ? (
            <div className="sc-detail-table">
              <table>
                <thead>
                  <tr>
                    <th>الحساب</th>
                    <th>الفرع</th>
                    <th>مدين</th>
                    <th>دائن</th>
                  </tr>
                </thead>
                <tbody>
                  {currentDebt.entries.map((r, i) => (
                    <tr key={i}>
                      <td>{r.name}</td>
                      <td>{r.branch}</td>
                      <td dir="ltr">{debtMoney(r.debit)}</td>
                      <td dir="ltr">{debtMoney(r.credit)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>
              {busy
                ? "جارٍ التحميل…"
                : currentDebt.count
                  ? "لا توجد أرصدة في الفروع المتاحة"
                  : "البيانات غير متاحة"}
            </p>
          )}
        </article>
      )}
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
                ][i]
              }
            </p>
            <Ranking entries={list.rows} available={list.available} />
          </article>
        ))}
        <article>
          <h2>{debtTitle}</h2>
          <p>
            الرصيد التراكمي لكل عميل في فرعه حتى {debtDate} · {unit}
          </p>
          {!debtors.length && (
            <p>
              {t.debts.count
                ? "لا توجد أرصدة مدينة"
                : busy
                  ? "جارٍ تحميل المديونية…"
                  : "بيانات المديونية غير متاحة"}
            </p>
          )}
          {!!debtors.length && (
            <p>
              {changed
                ? "حدّث التقرير لتطبيق الفترة الجديدة."
                : "اضغط على اسم العميل لعرض سندات القبض الشهرية خلال فترة التقرير."}
            </p>
          )}
          {debtors.map((r, i) => (
            <div className="sc-debtor" key={JSON.stringify([r.branchId, r.customerCode, query.from, query.to])}>
              <MonthlyReceipts debtor={r} rank={i + 1} range={query} currency={unit} changed={changed} />
              <small>
                آخر سند قبض　<bdi>{r.lastPayment || "—"}</bdi>　·　
                {r.lastAmount == null ? "—" : number(r.lastAmount)}
                {r.daysSincePayment != null && <>　·　منذ {r.daysSincePayment} يوم</>}
              </small>
              <small>
                آخر شراء　<bdi>{r.purchase?.date || "—"}</bdi>　·　{r.purchase ? number(r.purchase.amount) : "—"}
              </small>
            </div>
          ))}
        </article>
      </div>
      <article>
        <h2>أولويات المتابعة</h2>
        {notes.map((n) => (
          <p key={n}>{n}</p>
        ))}
        {!notes.length && <p>لا توجد تنبيهات إضافية من المصادر المتاحة.</p>}
      </article>
      <article id="sc-sources">
        <div className="sc-actions">
          <h2>حالة الفروع ومصادر البيانات</h2>
          {incomplete.length > 1 && (
            <button className="sc-retry" disabled={changed} onClick={() => retry?.()}>
              ↻ إعادة محاولة الفروع الناقصة ({incomplete.length})
            </button>
          )}
        </div>
        {changed && <p>طبّق تغييرات الفروع أو الفترة من أعلى الصفحة قبل إعادة المحاولة.</p>}
        {rows.map((r) => {
          const loading = pending.has(r.id);
          const tried = attempted?.has(r.id);
          const needsRetry = incomplete.includes(r);
          return (
            <div className="sc-source" key={r.id}>
              <b>{r.name}</b>
              <span aria-live="polite">
                {loading ? (tried ? "جارٍ استكمال البيانات…" : "قيد التحديث") : status(r)}
              </span>
              <small>
                {r.report?.currency} {r.report?.stock && "· مخزون " + r.report.stock.date}
              </small>
              {(needsRetry || (loading && tried)) && (
                <button
                  className="sc-retry"
                  disabled={changed || loading}
                  aria-label={"إعادة المحاولة لفرع " + r.name}
                  onClick={() => retry?.(r.id)}
                >
                  {loading ? "جارٍ المحاولة…" : "↻ إعادة المحاولة"}
                </button>
              )}
            </div>
          );
        })}
        {rows.some((r) => r.configured && attempted?.has(r.id) && !pending.has(r.id) && !r.report?.stock) && (
          <p>إذا استمر نقص المخزون، تأكد من وجود تقرير مخزون معتمد ومكتمل للفرع حتى نهاية الفترة.</p>
        )}
        <p>
          المبيعات من الفواتير المعتمدة بعد المرتجعات وقبل الضريبة. العدد والمتوسط يستبعدان إشعارات الإرجاع. يُحسب
          العميل مرة لكل فرع. التحصيل من سندات قبض العملاء بعملة الشركة. مديونية الزبائن وأعلى 10 عملاء يستبعدان
          الحسابات الداخلية المعتمدة والسلف والمديونيات القديمة. الأرصدة المدينة الحالية بعملة الشركة، مستقلة عن
          فترة المبيعات. آخر سند قبض هو آخر Payment Entry معتمد للعميل بعملة حسابه، ولا يشمل قيود اليومية أو قبض
          POS دون سند. آخر شراء هو إجمالي آخر فاتورة بيع معتمدة باستثناء المرتجعات. الشرطة تعني غياب البيانات.
        </p>
        <p>
          صافي الربح من قائمة الأرباح والخسائر. الهامش والمقارنة يشملان الفروع ذات البيانات المتطابقة فقط. الراكد
          من أحدث تحليل مخزون معتمد لكل فرع حتى نهاية الفترة. يبدأ الأسبوع يوم السبت بتوقيت طرابلس.
        </p>
      </article>
    </div>
  );
}
