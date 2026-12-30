"use client";
import { useEffect, useState, useRef } from "react";
import {
  details,
  debtDisplay,
  debtWidths,
  views,
  headers,
  itemHeaders,
  inAge,
  type DetailKind,
  type View,
  type DetailResult,
} from "@/lib/command-details";
import { previous, type Range, type Row } from "@/lib/sales-command";
import { CustomerHistory, DebtDates, yearToDate, debtMetrics, type Customer } from "./DebtReview";
import { download, type Sheet } from "./export";

const size = 40;
const fmt = (v: string | number | null) =>
  v === null ? "—" : typeof v === "number" ? v.toLocaleString("en-US", { maximumFractionDigits: 3 }) : v;
const hints: Record<DetailKind, string> = {
  sales: "صافي البيع قبل الضريبة بعد خصم المرتجعات، ويشمل المبيعات بين الفروع.",
  payments: "سندات قبض العملاء المعتمدة بعملة الشركة. يحدد المندوب من مجموعة العميل المعتمدة.",
  debts:
    "الحسابات المدينة حتى نهاية الفترة بعد استبعاد التعاملات الداخلية والسلف والمديونيات القديمة. اضغط اسم العميل لعرض حركته الشهرية. الشرطة تعني غياب البيانات.",
  invoices: "فواتير البيع المعتمدة دون إشعارات الإرجاع. اضغط رقم الفاتورة لعرض أصنافها وأسعارها.",
  profit:
    "قائمة الأرباح والخسائر حسب دليل حسابات كل فرع. تشمل البنود الفرعية والمجاميع، ويؤخذ صافي الربح من ملخص القائمة.",
};
function expected(row: Row, k: DetailKind) {
  const r = row.report;
  if (k === "sales") return r?.bills?.sales;
  if (k === "invoices") return r?.bills?.invoices;
  if (k === "debts") return r?.debts?.total;
  return r?.[k];
}
type Target = { branch: string; invoice: string };
function useDetails(
  ids: string,
  kind: DetailKind,
  view: View,
  { from, to }: Range,
  unit: string,
  target?: Target,
) {
  const [results, set] = useState<Record<string, DetailResult | null>>({});
  const [attempt, retry] = useState({ only: "" });
  const [busy, loading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const queue = (attempt.only || ids).split(",").filter(Boolean);
    async function worker() {
      while (queue.length && !controller.signal.aborted) {
        const branch = queue.shift()!;
        let data: DetailResult | null = null;
        try {
          const params = new URLSearchParams({ branch, kind, view, from, to, invoice: target?.invoice ?? "" });
          const res = await fetch("/api/qararah365/command/details?" + params, {
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(245000)]),
          });
          if (!res.ok) throw Error();
          const body = await res.json();
          if (body.currency !== unit || !Array.isArray(body.rows) || !Number.isFinite(body.total)) throw Error();
          data = body;
        } catch {
          /* Branch failure remains visible. */
        }
        if (!controller.signal.aborted) set((prev) => ({ ...prev, [branch]: data }));
      }
    }
    void Promise.all([worker(), worker()]).then(() => {
      if (!controller.signal.aborted) loading(false);
    });
    return () => controller.abort();
  }, [ids, kind, view, from, to, unit, target, attempt]);
  return {
    results,
    busy,
    retryBranch: (id: string) => {
      loading(true);
      retry({ only: id });
    },
    reload: () => {
      loading(true);
      set({});
      retry({ only: "" });
    },
  };
}
function Table({ sheet, open, debt = false }: { sheet: Sheet; open?: (index: number) => void; debt?: boolean }) {
  const display = debt ? debtDisplay : fmt;
  return (
    <div className="sc-detail-table">
      <table>
        <thead>
          <tr>
            {sheet.headers.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sheet.rows.map((row, i) => (
            <tr key={i}>
              {row.map((value, j) => (
                <td
                  key={j}
                  data-direction={sheet.headers[j] === "الاتجاه" ? String(value).split(" · ")[0] : undefined}
                >
                  {open && j === (debt ? 1 : 0) ? (
                    <button onClick={() => open(i)}>{display(value)}</button>
                  ) : (
                    <bdi>{display(value)}</bdi>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function InvoiceItems({
  target,
  range,
  unit,
  close,
}: {
  target: Target;
  range: Range;
  unit: string;
  close: () => void;
}) {
  const { results, busy, reload } = useDetails(target.branch, "invoices", "branches", range, unit, target);
  const data = results[target.branch];
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [data]);
  return (
    <div ref={panel} className="sc-bill">
      <div className="sc-actions">
        <h3>
          أصناف الفاتورة <bdi>{target.invoice}</bdi>
        </h3>
        <button onClick={close}>إغلاق الأصناف</button>
      </div>
      {busy ? (
        <p>جارٍ جلب الأصناف…</p>
      ) : data ? (
        <>
          <Table sheet={{ name: "الأصناف", headers: itemHeaders, rows: data.rows.map((r) => r.cells) }} />
          <b>
            صافي الأصناف {fmt(data.total)} {unit}
          </b>
        </>
      ) : (
        <button onClick={reload}>تعذر جلب الأصناف · إعادة المحاولة</button>
      )}
    </div>
  );
}
type Props = {
  outside: string[];
  kind: DetailKind;
  scope: Row[];
  unit: string;
  range: Range;
  close: () => void;
  changed: boolean;
};
export default function Details(props: Props) {
  const [period, apply] = useState(yearToDate(props.range.to));
  const [view, select] = useState<View>("branches");
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "start" });
  }, []);
  return (
    <article className="sc-detail sc-report" data-report={props.kind} ref={panel}>
      <div className="sc-actions">
        <h2>{details[props.kind]}</h2>
        <button onClick={props.close}>إغلاق التقرير ×</button>
      </div>
      <p>{hints[props.kind]}</p>
      {props.kind === "sales" && (
        <div className="sc-actions sc-views">
          {(Object.keys(views) as View[]).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => select(v)}>
              {views[v]}
            </button>
          ))}
        </div>
      )}
      {props.kind === "debts" && <DebtDates today={props.range.to} apply={apply} />}
      <DetailBody
        key={view + period.from + period.to}
        {...props}
        range={props.kind === "debts" ? period : props.range}
        view={view}
      />
    </article>
  );
}
function DetailBody({ scope, kind, view, unit, range, changed, outside }: Props & { view: View }) {
  const ids = scope.map((r) => r.id).join(",");
  const { results, busy, reload, retryBranch } = useDetails(ids, kind, view, range, unit);
  const [customer, show] = useState<Customer>();
  const [minimum, limit] = useState("");
  const [branch, select] = useState(""),
    [search, find] = useState(""),
    [group, assign] = useState(""),
    [rep, pick] = useState(""),
    [age, filter] = useState("");
  const [page, go] = useState(0),
    [target, open] = useState<Target>(),
    [saving, save] = useState(false),
    [error, warn] = useState("");
  const prior = previous(range);
  const chosen = scope.filter((b) => !branch || b.id === branch);
  const valid = chosen.filter((b) => results[b.id]);
  const issues = chosen.flatMap((b) => {
    const r = results[b.id],
      before = expected(b, kind);
    if (!r) return r === null ? [b.name + " · تعذر جلب التفاصيل"] : [];
    const warnings = r.warnings.map((w) => b.name + " · " + w);
    if (
      (kind !== "debts" || range.to === b.report?.debts?.date) &&
      (before == null || Math.abs(before - r.total) > 0.005)
    )
      warnings.push(b.name + " · تختلف التفاصيل عن البطاقة. حدّث التقرير الرئيسي للمطابقة.");
    return warnings;
  });
  if (!branch && outside.length) issues.push("فروع لم تتوفر بياناتها أو عملتها · " + outside.join("، "));
  const all = valid.flatMap((b) => results[b.id]!.rows.map((r) => ({ ...r, branch: b.id, name: b.name })));
  const options = (key: "rep" | "group") =>
    [...new Set(all.map((r) => r[key]).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b, "ar"));
  const filtered = all.filter(
    (r) =>
      (!group || r.group === group) &&
      (!rep || r.rep === rep) &&
      inAge(r.days, age) &&
      (kind !== "debts" || Math.round(r.value * 1000) >= Math.round(Number(minimum) * 1000)) &&
      (!search.trim() ||
        (kind === "debts" ? [r.cells[0], r.debt?.code] : r.cells)
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase())),
  );
  if (kind === "sales" || kind === "debts") filtered.sort((a, b) => b.value - a.value);
  if (kind === "payments" || kind === "invoices")
    filtered.sort((a, b) => String(b.cells[1]).localeCompare(String(a.cells[1])));
  const total =
    kind === "profit"
      ? valid.reduce((s, b) => s + results[b.id]!.total, 0)
      : filtered.reduce((s, r) => s + r.value, 0);
  const title = details[kind] + (kind === "sales" ? " حسب " + views[view] : "");
  const debt = kind === "debts";
  const display = debt ? debtDisplay : fmt;
  const byBranch = kind === "sales" && view === "branches";
  const table: Sheet = {
    name: title,
    headers: byBranch ? headers(kind, view) : ["الفرع", ...headers(kind, view)],
    rows: filtered.map((r) => (byBranch ? r.cells : [r.name, ...r.cells])),
  };
  const visible = filtered.slice(page * size, (page + 1) * size);
  const pageRows = debt
    ? table.rows.slice(page * size, (page + 1) * size)
    : visible.map((r) => (byBranch ? r.cells : [r.cells[0], r.name, ...r.cells.slice(1)]));
  const hasFilters = !!(age || search || rep || group || minimum);
  const metrics = kind === "debts" ? debtMetrics(filtered, total) : [];
  const summary = valid.length ? display(total) + (kind === "invoices" ? " فاتورة" : "") : "—";
  const caption =
    valid.length +
    " من " +
    chosen.length +
    " فروع · " +
    unit +
    " · " +
    summary +
    (issues.length ? " · تنبيهات" : "") +
    (hasFilters ? " · نتائج مفلترة" : "");
  const sheets: Sheet[] = [
    {
      name: "ملخص الفروع",
      headers: ["الفرع", kind === "invoices" ? "عدد الفواتير" : details[kind], "التغطية"],
      rows: chosen.map((b) => [
        b.name,
        !results[b.id]
          ? null
          : kind === "profit"
            ? results[b.id]!.total
            : filtered.filter((r) => r.branch === b.id).reduce((s, r) => s + r.value, 0),
        results[b.id] ? "متاح" : "غير متاح",
      ]),
    },
    table,
  ];
  if (kind === "debts") {
    sheets.unshift({
      name: "مؤشرات المديونية",
      headers: ["المؤشر", unit],
      rows: metrics.map(([label, value]) => [label, value]),
    });
  }
  if (issues.length) sheets.push({ name: "تنبيهات", headers: ["تنبيهات المطابقة"], rows: issues.map((w) => [w]) });
  const printPdf = table.rows.length > 200 || JSON.stringify(sheets).length > 65000;
  async function exportRows(type: "pdf" | "xlsx") {
    warn("");
    save(true);
    try {
      if (type === "pdf" && printPdf) {
        const win = window.open("", "_blank");
        if (!win) throw Error();
        const doc = win.document;
        doc.documentElement.dir = "rtl";
        doc.title = title;
        const style = doc.createElement("style");
        style.textContent =
          "@page{size:A4 landscape;margin:10mm}body{font:12px Arial;color:#16364f}table{width:100%;border-collapse:collapse}td,th{padding:5px;border:1px solid #aac}th{background:#edf6f5}tr{break-inside:avoid}";
        if (debt)
          style.textContent += `
          @page{size:A4 landscape;margin:8mm}
          body{margin:0} h4{break-after:avoid} thead{display:table-header-group}
          .debt{table-layout:fixed;font-size:10px;line-height:1.45}
          .debt th,.debt td{padding:4px 2px;text-align:center}
          .debt td{overflow-wrap:anywhere}
          .debt td:nth-child(2),.debt td:nth-child(3){text-align:right}
          .debt td:nth-child(9),.debt td:nth-child(12){white-space:nowrap;direction:ltr}
          .debt td:nth-child(7){font-weight:bold}
          .debt tbody tr:nth-child(even){background:#f2f7f7}`;
        doc.head.append(style);
        for (const label of [title, caption, range.from + " — " + range.to]) {
          const h = doc.createElement("h3");
          h.textContent = label;
          doc.body.append(h);
        }
        for (const sheet of sheets) {
          const h = doc.createElement("h4");
          h.textContent = sheet.name;
          doc.body.append(h);
          const t = doc.createElement("table");
          if (debt && sheet === table) {
            t.className = "debt";
            const cols = doc.createElement("colgroup");
            for (const width of debtWidths) {
              const col = doc.createElement("col");
              col.style.width = width + "%";
              cols.append(col);
            }
            t.append(cols);
          }
          doc.body.append(t);
          const header = t.createTHead().insertRow();
          for (const label of sheet.headers) {
            const th = doc.createElement("th");
            th.textContent = label;
            header.append(th);
          }
          const body = t.createTBody();
          for (const cells of sheet.rows) {
            const tr = body.insertRow();
            for (const v of cells) {
              const cell = tr.insertCell();
              cell.textContent = display(v);
              if (debt && typeof v === "number") cell.dir = "ltr";
            }
          }
        }
        win.print();
      } else await download(type, sheets, range, caption, title, debt);
    } catch {
      warn("تعذر التصدير. تأكد من السماح بالطباعة أو جرّب Excel.");
    } finally {
      save(false);
    }
  }
  const reset = () => {
    show(undefined);
    go(0);
    open(undefined);
  };
  return (
    <>
      <p>
        {range.from} — {range.to}{" "}
        {kind === "sales" && (
          <>
            {" "}
            · المقارنة {prior.from} — {prior.to}
          </>
        )}
      </p>
      <div className="sc-filters">
        <select
          aria-label="فرع التقرير"
          value={branch}
          onChange={(e) => {
            select(e.target.value);
            assign("");
            pick("");
            reset();
          }}
        >
          <option value="">الفروع المحددة</option>
          {scope.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
        <input
          type="search"
          aria-label="بحث في التقرير"
          placeholder="ابحث بالاسم أو الرقم"
          value={search}
          onChange={(e) => {
            find(e.target.value);
            reset();
          }}
        />
        {(["group", "rep"] as const).map((k) => {
          const list = options(k);
          return (
            list.length > 0 && (
              <select
                aria-label={k === "rep" ? "المندوب" : "المجموعة"}
                key={k}
                value={k === "rep" ? rep : group}
                onChange={(e) => {
                  (k === "rep" ? pick : assign)(e.target.value);
                  reset();
                }}
              >
                <option value="">{k === "rep" ? "جميع المندوبين" : "جميع المجموعات"}</option>
                {list.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            )
          );
        })}
        {kind === "debts" && (
          <select
            aria-label="أيام دون سداد"
            value={age}
            onChange={(e) => {
              filter(e.target.value);
              reset();
            }}
          >
            <option value="">أيام دون سداد</option>
            <option value="0">أقل من 30</option>
            <option value="30">30 – 59</option>
            <option value="60">60 – 89</option>
            <option value="90">90 فأكثر</option>
            <option value="none">بدون سند ظاهر</option>
          </select>
        )}
      </div>
      {kind === "debts" && (
        <>
          <div className="sc-debt-min">
            <label>
              الحد الأدنى للمديونية{" "}
              <input
                type="number"
                value={minimum}
                inputMode="decimal"
                placeholder="بدون حد"
                min="0"
                step="0.001"
                onChange={(e) => {
                  limit(e.target.value.startsWith("-") ? "0" : e.target.value);
                  reset();
                }}
              />
            </label>
            {["", "1000", "5000", "10000", "50000"].map((n) => (
              <button
                key={n}
                aria-pressed={minimum === n}
                onClick={() => {
                  limit(n);
                  reset();
                }}
              >
                {n ? fmt(Number(n)) + " فأكثر" : "بدون حد"}
              </button>
            ))}
          </div>
          {valid.length > 0 && (
            <>
              <div className="sc-debt-metrics">
                {metrics.map(([label, v]) => (
                  <div key={label}>
                    <span>{label}</span>
                    <strong dir="ltr">{display(v)}</strong>
                  </div>
                ))}
              </div>
              <p>
                الإجماليات للحسابات المطابقة فقط. يُحسب العميل مرة لكل فرع. التغيّر مقارنة بدين أول السنة، والرصيد
                الدائن في البداية يُحسب صفراً للدين. الشراء المتكرر دون سداد يعني فاتورتين أو أكثر بلا قبض خلال
                الفترة.
              </p>
            </>
          )}
        </>
      )}
      <div className="sc-actions">
        <b aria-live="polite">
          {busy ? "جارٍ التحميل · " : ""}
          {caption}
        </b>
        <div className="sc-actions">
          <button
            disabled={busy || changed}
            onClick={() => {
              reset();
              assign("");
              pick("");
              reload();
            }}
          >
            ↻ تحديث التفاصيل
          </button>
          {(["xlsx", "pdf"] as const).map((k) => (
            <button key={k} disabled={busy || !valid.length || saving || changed} onClick={() => exportRows(k)}>
              {k === "xlsx" ? "↓ Excel" : printPdf ? "طباعة / حفظ PDF" : "↓ PDF"}
            </button>
          ))}
        </div>
      </div>
      {kind === "profit" && valid.length > 0 && (
        <div className="sc-profit-branches">
          {valid.map((b) => (
            <span key={b.id}>
              {b.name} · <bdi>{fmt(results[b.id]!.total)}</bdi>
            </span>
          ))}
          {search && <p>البحث يصفّي البنود فقط. صافي الربح يشمل كامل القائمة.</p>}
        </div>
      )}
      {changed && <p>طبّق تغييرات الفترة والفروع من أعلى الصفحة.</p>}
      {chosen
        .filter((b) => results[b.id] === null)
        .map((b) => (
          <button
            className="sc-retry"
            key={b.id}
            disabled={busy || changed}
            onClick={() => {
              reset();
              retryBranch(b.id);
            }}
          >
            ↻ إعادة المحاولة · {b.name}
          </button>
        ))}
      {issues.map((s, i) => (
        <aside key={i}>{s}</aside>
      ))}
      {error && <p role="alert">{error}</p>}
      {customer && (
        <CustomerHistory
          key={JSON.stringify(customer)}
          customer={customer}
          range={range}
          unit={unit}
          close={() => show(undefined)}
        />
      )}
      {target && (
        <InvoiceItems
          key={JSON.stringify(target)}
          target={target}
          range={range}
          unit={unit}
          close={() => open(undefined)}
        />
      )}
      {visible.length ? (
        <Table
          debt={debt}
          sheet={{
            ...table,
            headers: byBranch || debt ? table.headers : [table.headers[1], "الفرع", ...table.headers.slice(2)],
            rows: pageRows,
          }}
          open={
            kind === "debts"
              ? (i) => {
                  const row = visible[i];
                  if (row.debt)
                    show({
                      branch: row.branch,
                      branchName: row.name,
                      name: String(row.cells[0]),
                      code: row.debt.code,
                      balance: row.value,
                      opening: row.debt.opening,
                      receipts: row.debt.receipts,
                      purchases: row.debt.purchases,
                    });
                }
              : kind === "invoices"
                ? (i) => open({ branch: visible[i].branch, invoice: visible[i].invoice! })
                : undefined
          }
        />
      ) : (
        !busy && <p>{valid.length ? "لا توجد نتائج مطابقة" : "التفاصيل غير متاحة"}</p>
      )}
      {filtered.length > size && (
        <div className="sc-actions">
          <button
            disabled={!page}
            onClick={() => {
              show(undefined);
              go(page - 1);
              open(undefined);
            }}
          >
            السابق
          </button>
          <span>
            {page + 1} / {Math.ceil(filtered.length / size)} · {filtered.length} سجل
          </span>
          <button
            disabled={(page + 1) * size >= filtered.length}
            onClick={() => {
              show(undefined);
              go(page + 1);
              open(undefined);
            }}
          >
            التالي
          </button>
        </div>
      )}
    </>
  );
}
