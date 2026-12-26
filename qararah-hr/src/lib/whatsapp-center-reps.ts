import "server-only";
import { repReport } from "./erp-reps";
import { branchConnections } from "./erpnext-sales";
import type { Rep } from "./rep-performance";
import { formatWhatsAppNumber, type ReportExport } from "./whatsapp-report-export";

const metrics = {
  sales: "صافي المبيعات",
  profit: "إجمالي الربح",
  collections: "التحصيل",
  growth: "النمو",
  customers: "العملاء",
  fresh: "العملاء الجدد",
};
type Metric = keyof typeof metrics;
const ledgerLabel = "السداد المحاسبي";

function fields(rep: Rep, priorAvailable: boolean) {
  return {
    [metrics.sales]: rep.sales,
    [metrics.profit]: rep.profit,
    "هامش الربح %": rep.profit !== null && rep.sales > 0 ? (100 * rep.profit) / rep.sales : null,
    "المستهدف الشهري": rep.target,
    "الإنجاز %": rep.achievement,
    "مبيعات الفترة السابقة": priorAvailable ? rep.prior : null,
    "النمو %": rep.growth,
    [metrics.collections]: rep.paid,
    [ledgerLabel]: rep.ledgerPaid,
    "مديونية العملاء": rep.due,
    "الخصم الإضافي": rep.discount,
    المرتجعات: rep.returns,
    "إشعارات الإرجاع": rep.returnCount,
    "فواتير البيع": rep.count,
    [metrics.customers]: rep.customers,
    "عملاء جدد": rep.fresh,
  };
}

const percent = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
function display(value: number | null, ratio: boolean) {
  if (value === null) return "—";
  return ratio ? percent.format(value) + "%" : formatWhatsAppNumber(value);
}

export async function centerReps(
  ids: string[],
  from: string,
  to: string,
  metric: Metric,
  detail?: number,
): Promise<ReportExport> {
  const month = to.slice(0, 7);
  // repReport uses its third argument as the inclusive month-to-date cutoff.
  if (
    from !== month + "-01" ||
    !/^20\d\d-\d\d-\d\d$/.test(to) ||
    !Number.isFinite(Date.parse(to)) ||
    new Date(to).toISOString().slice(0, 10) !== to
  )
    throw Error("يجب أن تبدأ الفترة بأول يوم من نفس الشهر.");

  const configs = await branchConnections();
  const branches = [...new Set(ids)].map((id) => {
    const branch = configs.find((b) => b.id === id);
    if (!branch) throw Error("الفرع غير متاح.");
    return branch;
  });
  if (!branches.length) throw Error("لم يتم تحديد فرع.");

  const signal = AbortSignal.timeout(220_000);
  const reports = [];
  // Keep invoice and payment queries bounded on the shared server.
  for (let i = 0; i < branches.length; i += 2) {
    signal.throwIfAborted();
    reports.push(
      ...(await Promise.all(
        branches.slice(i, i + 2).map(async (branch) => ({
          id: branch.id,
          name: branch.name,
          data: await repReport(branch, month, to, signal),
        })),
      )),
    );
  }

  const key = metric === "collections" ? "paid" : metric;
  const entries = reports.flatMap(({ id, name, data }) =>
    data.reps.map((rep) => {
      const values = fields(rep, data.priorAvailable);
      return {
        id,
        branch: name,
        currency: data.currency,
        group: data.currency || "?" + id,
        label: rep.person + " — " + name,
        person: rep.person,
        values,
        score: rep[key],
      };
    }),
  );
  // Number continuously for unambiguous replies, but compare scores only within a currency.
  entries.sort(
    (a, b) =>
      a.group.localeCompare(b.group) ||
      (b.score ?? -Infinity) - (a.score ?? -Infinity) ||
      a.person.localeCompare(b.person, "ar") ||
      a.id.localeCompare(b.id),
  );
  const ranked = entries.map((entry, i) => ({ ...entry, rank: i + 1 }));
  const selected = detail === undefined ? undefined : ranked[detail - 1];
  if (detail !== undefined && !selected) throw Error("رقم المندوب غير متاح.");
  const rows = selected ? [selected] : ranked;
  const scope = selected ? reports.filter((r) => r.id === selected.id) : reports;
  const summary: string[] = [];
  const chart: { label: string; value: number }[] = [];
  const singleCurrency = scope.every((r) => r.data.currency && r.data.currency === scope[0].data.currency);
  if (selected) {
    summary.push(`${selected.rank}. ${selected.label} (${selected.currency || "عملة غير محددة"})`);
    for (const [title, value] of Object.entries(selected.values))
      summary.push(title.replace(/ %$/, "") + ": " + display(value, title.endsWith("%")));
    const paid = selected.values[metrics.collections];
    const ledgerPaid = selected.values[ledgerLabel];
    if (paid !== null && ledgerPaid !== null && selected.currency) {
      const difference = ledgerPaid - paid;
      const gap = Math.abs(difference);
      if (gap >= 0.0005) {
        const comparison = difference > 0 ? "يزيد" : "يقل";
        const size = gap < 1 ? "بأقل من 1" : `بمقدار ${formatWhatsAppNumber(gap)}`;
        summary.push(
          `بلغ التحصيل من عملاء المجموعة ${formatWhatsAppNumber(paid)} ${selected.currency} بسندات قبض معتمدة، ` +
          `و${comparison} عنه السداد المحاسبي ${size} ${selected.currency} في كشف الذمم، الذي قد يشمل تسويات غير نقدية.`,
        );
      }
    }
  } else {
    let group = "";
    let count = 0;
    for (const row of ranked) {
      if (group !== row.group) {
        group = row.group;
        count = 0;
        summary.push(row.currency || row.branch + " — عملة غير محددة");
      }
      if (++count > 10) continue;
      summary.push(`${row.rank}. ${row.label}: ${display(row.score, metric === "growth")}`);
      if (singleCurrency && row.score !== null) chart.push({ label: row.label, value: row.score });
    }
    if (!ranked.length) summary.push("لا توجد بيانات للمندوبين خلال الفترة.");
  }
  const notes = scope.flatMap(({ name, data }) => {
    const warnings = [...data.warnings];
    if (data.audit.linked < data.audit.count) warnings.push("بعض الفواتير غير منسوبة إلى مندوب.");
    if (data.audit.unassignedReceipts) warnings.push("بعض التحصيلات غير منسوبة إلى مندوب.");
    return warnings.map((w) => name + ": " + w);
  });
  if (notes.length) summary.push("تنبيه • " + notes.slice(0, 3).join(" · "));
  return {
    key: "center_reps",
    title: selected ? "بطاقة المندوب — " + selected.person : "ترتيب المندوبين حسب " + metrics[metric],
    branchId: scope.length === 1 ? scope[0].id : "holding",
    branch: scope.map((r) => r.name).join("، "),
    period: from + " — " + to,
    source: "ERPNext",
    updatedAt: new Date().toISOString(),
    summary,
    notes,
    columns: ["الرقم", "المندوب", "الفرع", "العملة", ...Object.keys(rows[0]?.values ?? {})],
    rows: rows.map((r) => [r.rank, r.person, r.branch, r.currency, ...Object.values(r.values)]),
    ...(chart.length ? { chart } : {}),
  };
}
