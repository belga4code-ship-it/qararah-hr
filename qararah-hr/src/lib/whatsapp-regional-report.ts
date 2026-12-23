import type { ReportExport } from "./whatsapp-report-export";
export type BranchMetric = { name: string; currency: string | null; value: number | null };
export type BranchOutcome = { id: string; label: string; document: ReportExport | null; currency: string | null; source: string | null };
const amount = (n: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(Math.trunc(n));
const value = (v: unknown) => typeof v === "number" && Number.isFinite(v) ? v : null;
const confirmedCurrency = (v: string | null | undefined) => v && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : null;

export function canConfirmCompanyCurrency(reportKey: string, source: string, doc: ReportExport) {
  if (!["stock", "branch_manager", "sales_today", "sales_month", "branch_comparison", "customer_group_sales"].includes(reportKey)) return false;
  if (reportKey === "branch_manager") return doc.rows.some(row => row[0] === "المبيعات" && row[3] === "ERPNext");
  if (reportKey === "sales_month") return doc.rows[0]?.[4] === "ERPNext";
  if (reportKey === "customer_group_sales") return source.includes("ERPNext");
  return source === "ERPNext";
}

export function branchMetrics(doc: ReportExport, companyCurrency: string | null): BranchMetric[] {
  const metrics = new Map<string, BranchMetric>();
  const add = (name: string, currency: string | null, n: number | null) => {
    const unit = currency === "سجل" ? currency : confirmedCurrency(currency);
    const key = `${name}\u0000${unit || ""}`;
    const old = metrics.get(key);
    if (!old) metrics.set(key, { name, currency: unit, value: n });
    else old.value = old.value === null || n === null ? null : old.value + n;
  };
  const company = confirmedCurrency(companyCurrency);
  switch (doc.key) {
    case "stock":
      add("قيمة المخزون", company, doc.rows.every(row => value(row[5]) !== null) ?
        doc.rows.reduce((sum, row) => sum + (value(row[5]) ?? 0), 0) : null); break;
    case "receivables":
      if (!doc.audit?.checks.length) add("المديونية", company, 0);
      else for (const check of doc.audit.checks) add("المديونية", check.currency, value(check.calculatedTotal));
      break;
    case "branch_manager":
      for (const row of doc.rows) add(String(row[0]), row[2] === "عملة الشركة" ? company : String(row[2] || ""), value(row[1]));
      break;
    case "sales_today": add("المبيعات", company, value(doc.rows[0]?.[1])); break;
    case "sales_month": add("المبيعات", company, value(doc.rows[0]?.[3])); break;
    case "stagnant_stock": add("سجلات الأصناف الراكدة", "سجل", doc.rows.length); break;
    case "branch_comparison": add("المبيعات", company, value(doc.rows[0]?.[1])); break;
    case "customer_group_sales":
      add("المبيعات", company, doc.rows.every(row => value(row.at(-1)) !== null) ?
        doc.rows.reduce((sum, row) => sum + (value(row.at(-1)) ?? 0), 0) : null); break;
    case "customer_group_profit": {
      const currencyIndex = doc.columns.indexOf("العملة");
      const profitIndex = doc.columns.findIndex(c => c === "الربح الإجمالي" || c === "إجمالي الربح");
      const salesIndex = doc.columns.findIndex(c => c === "المبيعات" || c === "إجمالي المبيعات");
      if (currencyIndex < 0 || profitIndex < 0 || salesIndex < 0 || !doc.rows.length) {
        add("الربح الإجمالي", null, null); add("المبيعات", null, null); break;
      }
      for (const row of doc.rows) { const currency = String(row[currencyIndex] || "");
        add("الربح الإجمالي", currency, value(row[profitIndex])); add("المبيعات", currency, value(row[salesIndex])); }
      break;
    }
    case "customer_group_collections":
      if (!doc.rows.length) { for (const name of ["المبيعات", "التحصيل", "المديونية"]) add(name, null, null); }
      for (const row of doc.rows) { const currency = String(row[1] || "");
        add("المبيعات", currency, value(row[2])); add("التحصيل", currency, value(row[3])); add("المديونية", currency, value(row[4])); }
      break;
  }
  return [...metrics.values()];
}
export function buildRegionalSummary(label: string, reportKey: string, outcomes: BranchOutcome[], retryPermissions: string[]) {
  const metricRows = outcomes.map(item => item.document ? branchMetrics(item.document, item.currency) : []);
  const metricNames = [...new Set(metricRows.flat().map(item => item.name))];
  const totalLines: string[] = [];
  for (const name of metricNames) {
    const entries = metricRows.flat().filter(item => item.name === name);
    const incomplete = outcomes.some((outcome, index) => !outcome.document ||
      !metricRows[index].some(metric => metric.name === name) ||
      metricRows[index].some(metric => metric.name === name && (!metric.currency || metric.value === null)));
    const units = [...new Set(entries.map(item => item.currency).filter((unit): unit is string => Boolean(unit)))];
    if (!units.length) { totalLines.push(`${name}: غير متاح لعدم تأكيد البيانات أو العملة`); continue; }
    for (const unit of units) {
      const usable = entries.filter(item => item.currency === unit && item.value !== null);
      if (!usable.length) { totalLines.push(`${name} ${unit}: غير متاح`); continue; }
      const sum = usable.reduce((n, item) => n + item.value!, 0);
      totalLines.push(`${name} ${unit}: ${amount(sum)}${incomplete ? " (جزئي، يحتاج مراجعة)" : ""}`);
    }
  }
  if (!totalLines.length) totalLines.push("الإجمالي غير متاح لعدم اكتمال البيانات.");
  const branchLines = outcomes.map((item, index) => {
    if (!item.document) return { item, text: "غير متاح" };
    const metrics = metricRows[index];
    const text = metrics.length ? metrics.map(metric =>
      `${metric.name}: ${metric.value === null ? "غير متاح" : amount(metric.value)} ${metric.currency || "عملة غير مؤكدة"}`).join(" ؛ ") :
      item.document.summary.join(" ؛ ") || "لا توجد بيانات ظاهرة";
    const unavailableNotes = (item.document.notes || []).filter(note => note.includes("غير متاح"));
    return { item, text: [text, ...unavailableNotes].join(" ؛ ") };
  });
  const unavailable = outcomes.filter(item => !item.document).map(item => item.label);
  const lines = [`📊 ${label}`, "إجمالي الفروع:", ...totalLines, "\nتفاصيل الملخص لكل فرع:",
    ...branchLines.map(({ item, text }) => `• ${item.label}: ${text}${item.document ? ` (المصدر: ${item.source || "غير متاح"}، تحديث: ${item.document.updatedAt})` : ""}`)];
  if (unavailable.length) lines.push(`تقرير غير مكتمل؛ بيانات غير متاحة: ${unavailable.join("، ")}.`);
  lines.push("لا تُجمع العملات المختلفة. الأرقام بدون كسور، والإجماليات الجزئية لا تمثل كل الفروع.",
    "الإجمالي محسوب من القيم الأصلية قبل حذف الكسور وقد يختلف عن مجموع الأرقام الظاهرة.");
  const sources = [...new Set(outcomes.flatMap(item => item.source ? [item.source] : []))];
  const document: ReportExport = { key: `regional_${reportKey}`, branchId: "holding", title: label,
    branch: label, period: outcomes.find(item => item.document)?.document?.period || "الفترة المطلوبة",
    source: sources.join(" + ") || "غير متاح", updatedAt: new Date().toISOString(),
    summary: totalLines, columns: ["الفرع", "ملخص البيانات", "المصدر", "آخر تحديث"],
    rows: branchLines.map(({ item, text }) => [item.label, text, item.source || "غير متاح", item.document?.updatedAt || "غير متاح"]),
    notes: ["البيانات لكل فرع بشكل مستقل. لا تُجمع العملات المختلفة.",
      "الإجمالي محسوب من القيم الأصلية قبل حذف الكسور وقد يختلف عن مجموع الأرقام الظاهرة.",
      "الإجمالي الجزئي يستثني البيانات غير المتاحة أو العملات غير المؤكدة.",
      ...(unavailable.length ? [`فروع غير متاحة: ${unavailable.join("، ")}`] : [])], retryPermissions };
  return { text: lines.join("\n"), source: document.source, document };
}
