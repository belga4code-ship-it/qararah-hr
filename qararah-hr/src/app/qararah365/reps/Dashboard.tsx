"use client";
import { useEffect, useState } from "react";
import { monthRange, type BranchReport, type Rep } from "@/lib/rep-performance";
import { BranchChoices, useSavedBranches, saveBranches } from "../BranchChoices";
import { selectedBranches, type Branch } from "@/lib/sales-command";
import { number, percent } from "../command/Visuals";
import { download, type Sheet } from "../command/export";

type Result = Branch & { report?: BranchReport; error?: string };
type Individual = Rep & { key: string; branch: string; priorAvailable: boolean };
const metrics = {
  sales: "صافي المبيعات",
  profit: "الربحية المبدئية",
  paid: "تحصيل مجموعة العملاء",
  achievement: "تحقيق المستهدف",
  fresh: "العملاء الجدد",
  due: "المديونيات",
  returns: "المرتجعات",
};
type Metric = keyof typeof metrics;
const title = "أداء مندوبي المبيعات";
const fmt = (n: number | null) => (n === null ? "—" : number(n));
const ratio = (n: number | null) => (n === null ? "—" : number(n) + "%");
const keyOf = (b: Result) => b.report?.currency || b.id;
function useBranches(branches: Branch[], query: { ids: string[]; month: string }) {
  const [data, set] = useState<{ query: typeof query; results: Result[] }>();
  useEffect(() => {
    const controller = new AbortController();
    const queue = selectedBranches(branches, query.ids).filter((b) => b.configured);
    const results: Result[] = [];
    async function load() {
      while (queue.length && !controller.signal.aborted) {
        const branch = queue.shift()!;
        const result: Result = { ...branch };
        try {
          const params = new URLSearchParams({ branch: branch.id, month: query.month });
          const res = await fetch("/api/qararah365/reps?" + params, {
            cache: "no-store",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(245000)]),
          });
          const body = await res.json();
          if (res.ok) result.report = body;
          else result.error = body.error || "تعذر جلب البيانات.";
        } catch {
          result.error = "تعذر تحميل التقرير أو انتهت المهلة.";
        }
        if (!controller.signal.aborted) {
          results.push(result);
          set({ query, results: [...results] });
        }
      }
    }
    void load();
    void load();
    return () => controller.abort();
  }, [branches, query]);
  const rows: Result[] = selectedBranches(branches, query.ids).map(
    (b) => (data?.query === query && data.results.find((r) => r.id === b.id)) || b,
  );
  return rows;
}
function Card({ rep: r, unit }: { rep: Individual; unit: string }) {
  const details: [string, string][] = [
    ["المبيعات", fmt(r.sales)],
    ["الربحية المبدئية", fmt(r.profit)],
    ["نسبة الربحية المبدئية", ratio(r.profit !== null && r.sales > 0 ? (r.profit / r.sales) * 100 : null)],
    ["المستهدف الشهري", fmt(r.target)],
    ["الإنجاز", ratio(r.achievement)],
    ["النمو", r.growth === null ? "—" : percent(r.growth)],
    ["الشهر السابق", r.priorAvailable ? fmt(r.prior) : "—"],
    ["تحصيل مجموعة العملاء", fmt(r.paid)],
    ["السداد في تحليل المدينين", fmt(r.ledgerPaid)],
    ["مديونية العملاء", fmt(r.due)],
    ["الخصم الإضافي", fmt(r.discount)],
    ["المرتجعات", fmt(r.returns)],
    ["إشعارات الإرجاع", fmt(r.returnCount)],
    ["فواتير البيع", fmt(r.count)],
    ["العملاء", fmt(r.customers)],
    ["عملاء جدد", fmt(r.fresh)],
  ];
  return (
    <article className="rep-card">
      <small>بطاقة الأداء · {unit}</small>
      <h2>{r.person}</h2>
      <p>{r.branch}</p>
      {r.achievement !== null ? (
        <>
          <progress aria-label="نسبة الإنجاز" max="100" value={Math.max(0, Math.min(100, r.achievement))} />
          <p>{r.achievement >= 100 ? "بلغ المستهدف الشهري" : "المتبقي للمستهدف " + fmt(r.target! - r.sales)}</p>
        </>
      ) : (
        <p>لم يُحدّد مستهدف لهذا الشهر.</p>
      )}
      <dl>
        {details.map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd dir="ltr">{v}</dd>
          </div>
        ))}
      </dl>
    </article>
  );
}
function auditText(b: Result) {
  if (!b.configured) return "غير مهيأ";
  if (b.error) return b.error;
  if (!b.report) return "جارٍ الفحص…";
  const r = b.report;
  if (!r.audit.count) return "لا توجد فواتير خلال الفترة";
  return r.verified ? "تطابقت عينة المستند" : "العينة غير مؤكدة";
}

type Props = { today: string; branches: Branch[]; userId: string };
const storageKey = (userId: string) => "sales-reps.branches." + userId;
export default function Dashboard(props: Props) {
  const ids = useSavedBranches(props.branches, storageKey(props.userId));
  return ids ? <RepDashboard {...props} ids={ids} /> : <p>جارٍ تجهيز الفروع…</p>;
}

function RepDashboard({ today, branches, userId, ids }: Props & { ids: string[] }) {
  const [query, run] = useState({ ids, month: today.slice(0, 7) });
  const [draft, edit] = useState(query);
  const [sort, order] = useState<Metric>("sales");
  const [search, find] = useState("");
  const [selected, pick] = useState("");
  const [currency, choose] = useState("");
  const [saving, save] = useState(false);
  const [error, warn] = useState("");
  const range = monthRange(query.month, today);
  const rows = useBranches(branches, query);
  const ready = rows.filter((b) => b.report);
  const pending = rows.filter((b) => b.configured && !b.report && !b.error).length;
  const keys = [...new Set(ready.map(keyOf))];
  const active = keys.includes(currency) ? currency : keys.includes("LYD") ? "LYD" : keys[0];
  const scope = ready.filter((b) => keyOf(b) === active);
  const unit = scope[0]?.report?.currency || scope[0]?.name || "—";
  const teams = scope
    .flatMap((b) =>
      b.report!.reps.map((r) => ({
        ...r,
        branch: b.name,
        key: b.id + ":" + r.person,
        priorAvailable: b.report!.priorAvailable,
      })),
    )
    .sort(
      (a, b) =>
        (b[sort] ?? -Infinity) - (a[sort] ?? -Infinity) ||
        b.sales - a.sales ||
        a.person.localeCompare(b.person, "ar"),
    );
  const visible = teams.filter((r) =>
    (r.person + " " + r.branch).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const rep = visible.find((r) => r.key === selected) ?? visible[0];
  const count = scope.reduce((n, b) => n + b.report!.audit.count, 0);
  const linked = scope.reduce((n, b) => n + b.report!.audit.linked, 0);
  const missing = scope.reduce((n, b) => n + b.report!.audit.unassigned, 0);
  const max = Math.max(1, ...visible.map((r) => Math.abs(r[sort] ?? 0)));
  const valid = /^20\d\d-(0[1-9]|1[0-2])$/.test(draft.month) && draft.month <= today.slice(0, 7);
  const label = query.ids.length === branches.length ? "جميع الفروع" : rows.map((b) => b.name).join("، ");
  const changed = draft.ids !== query.ids || draft.month !== query.month;
  const hasSelection = branches.some((b) => b.configured && draft.ids.includes(b.id));
  const partial = rows.some((b) => !b.report || b.report.audit.linked < b.report.audit.count);
  async function exportReport(kind: "xlsx" | "pdf") {
    warn("");
    save(true);
    try {
      const sheets: Sheet[] = [
        {
          name: "المبيعات",
          headers: ["المندوب", "الفرع", "الصافي", "الربحية المبدئية", "السابقة", "النمو %"],
          rows: visible.map((r) => [
            r.person,
            r.branch,
            r.sales,
            r.profit,
            r.priorAvailable ? r.prior : null,
            r.growth,
          ]),
        },
        {
          name: "التحصيل",
          headers: [
            "المندوب",
            "الفرع",
            "تحصيل المجموعة",
            "السداد في تحليل المدينين",
            "مديونية العملاء",
            "المرتجعات",
          ],
          rows: visible.map((r) => [r.person, r.branch, r.paid, r.ledgerPaid, r.due, r.returns]),
        },
        {
          name: "النشاط",
          headers: ["المندوب", "الفرع", "الفواتير", "العملاء", "الجدد", "الإرجاع"],
          rows: visible.map((r) => [r.person, r.branch, r.count, r.customers, r.fresh, r.returnCount]),
        },
        {
          name: "المستهدفات والخصم",
          headers: ["المندوب", "الفرع", "المستهدف", "الإنجاز %", "الخصم"],
          rows: visible.map((r) => [r.person, r.branch, r.target, r.achievement, r.discount]),
        },
        {
          name: "الربط",
          headers: ["الفرع", "العملة", "المستندات", "المرتبطة", "صافي غير مرتبط", "الفحص"],
          rows: rows.map((b) => [
            b.name,
            b.report?.currency ?? null,
            b.report?.audit.count ?? null,
            b.report?.audit.linked ?? null,
            b.report?.audit.unassigned ?? null,
            auditText(b),
          ]),
        },
      ];
      await download(
        kind,
        sheets,
        range,
        label + " · " + unit + " · " + visible.length + " مندوب" + (partial ? " · تغطية جزئية" : ""),
        title,
      );
    } catch {
      warn("تعذر التصدير. جرّب فرعًا واحدًا أو عددًا أقل من المندوبين.");
    } finally {
      save(false);
    }
  }
  return (
    <div dir="rtl" className="sc reps">
      <header>
        <div>
          <small>قرارة 365　/　فريق المبيعات</small>
          <h1>مركز أداء مندوبي المبيعات</h1>
        </div>
        <div className="sc-actions">
          {(["xlsx", "pdf"] as const).map((k) => (
            <button
              key={k}
              disabled={changed || !!pending || !ready.length || saving}
              onClick={() => exportReport(k)}
            >
              ↓ {k === "xlsx" ? "Excel" : "PDF"}
            </button>
          ))}
        </div>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && hasSelection) {
            saveBranches(storageKey(userId), branches, draft.ids);
            run({ ...draft });
            choose("");
            pick("");
            find("");
            warn("");
          }
        }}
      >
        <BranchChoices branches={branches} ids={draft.ids} choose={(ids) => edit({ ...draft, ids })} />
        <label>
          شهر الأداء
          <input
            required
            type="month"
            min="2000-01"
            max={today.slice(0, 7)}
            value={draft.month}
            onChange={(e) => edit({ ...draft, month: e.target.value })}
          />
        </label>
        <button disabled={!valid || !hasSelection || (!!pending && !changed)}>تحديث التقرير ↻</button>
      </form>
      {!hasSelection ? (
        <p role="alert">حدد فرعًا مهيأً على الأقل.</p>
      ) : (
        changed && <p role="status">اضغط تحديث التقرير لتطبيق الاختيار قبل التصدير.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="sc-status" aria-live="polite">
        <b>
          {label} ·{" "}
          <bdi>
            {range.from} — {range.to}
          </bdi>{" "}
          · {unit}
        </b>
        <span>
          {pending
            ? "جارٍ فحص " + pending + " فروع"
            : "تمت قراءة " + ready.length + " من " + rows.length + " فروع"}
        </span>
      </div>
      {keys.length > 1 && (
        <div className="sc-actions">
          عرض منفصل لكل عملة{" "}
          {keys.map((k) => (
            <button
              key={k}
              aria-pressed={active === k}
              onClick={() => {
                choose(k);
                pick("");
                find("");
              }}
            >
              {ready.find((b) => b.id === k)?.name || k}
            </button>
          ))}
        </div>
      )}
      {!!pending && <progress max={rows.length} value={rows.length - pending} />}
      {!pending && partial && (
        <aside>
          التغطية جزئية. يقتصر الترتيب على المبالغ المرتبطة. <a href="#rep-audit">راجع فحص الفواتير</a>
        </aside>
      )}
      <section className="sc-kpis">
        <article>
          <div>صافي المبيعات المرتبطة</div>
          <strong dir="ltr">{linked ? number(teams.reduce((n, r) => n + r.sales, 0)) : "—"}</strong>
          <small>{teams.length} سجل مندوب حسب الفرع</small>
        </article>
        <article>
          <div>نسبة ربط المستندات</div>
          <strong dir="ltr">{ratio(count ? (linked / count) * 100 : null)}</strong>
          <small>
            {linked} من {count} فاتورة وإشعار إرجاع
          </small>
        </article>
        <article>
          <div>صافي غير مرتبط</div>
          <strong dir="ltr">{count ? number(missing) : "—"}</strong>
          <small>مستبعد من الترتيب</small>
        </article>
      </section>
      <section className="rep-grid">
        <article>
          <h2>ترتيب المندوبين</h2>
          <div className="rep-tools">
            <label>
              رتّب حسب
              <select
                value={sort}
                onChange={(e) => {
                  order(e.target.value as Metric);
                  pick("");
                }}
              >
                {Object.entries(metrics).map(([key, value]) => (
                  <option key={key} value={key}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
            <label>
              بحث
              <input
                type="search"
                placeholder="اسم المندوب أو الفرع"
                value={search}
                onChange={(e) => find(e.target.value)}
              />
            </label>
          </div>
          <p>
            اختر المندوب لعرض بطاقته. المقارنة مع{" "}
            <bdi>
              {range.previousFrom} — {range.previousTo}
            </bdi>
          </p>
          <div className="rep-list">
            {visible.map((r, i) => (
              <button key={r.key} className="rep-line" aria-pressed={r === rep} onClick={() => pick(r.key)}>
                <span>{r[sort] === null ? "—" : i + 1}</span>
                <div>
                  <b>{r.person}</b>
                  <small>{r.branch}</small>
                </div>
                <div dir="ltr">
                  <b>{sort === "achievement" ? ratio(r[sort]) : fmt(r[sort])}</b>
                  <i>
                    <i style={{ width: (100 * Math.abs(r[sort] ?? 0)) / max + "%" }} />
                  </i>
                </div>
              </button>
            ))}
          </div>
          {!visible.length && (
            <p>
              {pending
                ? "جارٍ قراءة الفواتير…"
                : search
                  ? "لا توجد نتائج مطابقة."
                  : "لا توجد بيانات منسوبة لمندوب. راجع حالة الربط أدناه."}
            </p>
          )}
        </article>
        {rep && <Card rep={rep} unit={unit} />}
      </section>
      <article id="rep-audit">
        <h2>فحص ربط الفواتير لكل فرع</h2>
        {rows.map((b) => (
          <div className="rep-audit" key={b.id}>
            <div>
              <b>
                {b.name} · {b.report?.currency}
              </b>
              <span>{auditText(b)}</span>
            </div>
            {b.report && (
              <>
                <p>
                  مرتبط {b.report.audit.linked} من {b.report.audit.count}　·　فريق الفاتورة {b.report.audit.team}
                  　·　من الفاتورة الأصلية {b.report.audit.original}　·　مجموعة معرّفة {b.report.audit.group}
                  　·　مشترك {b.report.audit.shared}
                </p>
                <p>
                  بلا ربط {b.report.audit.missing}　·　تعذر التحقق أو نسب غير صحيحة {b.report.audit.invalid}
                  　·　صافي المستبعد {number(b.report.audit.unassigned)}　·　تحصيل غير منسوب{" "}
                  {fmt(b.report.audit.unassignedReceipts)}
                </p>
                {b.report.audit.groups.length > 0 && (
                  <p>مجموعات تحتاج مراجعة · {b.report.audit.groups.join("، ")}</p>
                )}
                {b.report.audit.priorMissing > 0 && (
                  <p>الشهر السابق به مستندات غير مرتبطة. لم تُحسب نسبة النمو.</p>
                )}
                {b.report.warnings.map((w) => (
                  <p className="rep-warning" key={w}>
                    {w}
                  </p>
                ))}
              </>
            )}
          </div>
        ))}
      </article>
      <article>
        <h2>كيف حُسب الأداء؟</h2>
        <p>
          كل مندوب مستقل داخل فرعه. تُوزّع المبالغ بنسب فريق الفاتورة التي مجموعها 100%، ويُحتسب المستند مرة لكل
          مشارك. الصافي قبل الضريبة وبعد المرتجعات، والخصم هو الخصم الإضافي على الفاتورة.
        </p>
        <p>
          التحصيل هو مجموع سندات القبض المعتمدة خلال الفترة لعملاء المجموعة، حسب مجموعة العميل الحالية. السداد
          والمديونية يظهران من تحليل المدينين قرارة، وقد يختلف السداد المحاسبي عن مجموع المقبوضات.
        </p>
        <p>
          العميل الجديد هو من لم يشترِ سابقًا من الشركة. الربحية المبدئية هي مجمل ربح الفواتير المنسوبة للمندوب قبل
          خصم المرتبات والمصاريف العامة والتشغيلية. نسبتها تساوي الربحية المبدئية مقسومة على صافي المبيعات × 100.
          تتم مقارنة الشهر الجاري بالأيام المقابلة من الشهر السابق. الرمز — يعني أن القيمة غير متاحة أو لا تنطبق.
          عند غياب فريق الفاتورة، تُنسب مجموعات العملاء المعتمدة بأسماء أشخاص كما هي؛ وتبقى المجموعات العامة وغير
          المعتمدة مستبعدة. المستهدفات اختيارية.
        </p>
      </article>
    </div>
  );
}
