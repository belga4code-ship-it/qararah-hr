import "server-only";
import {
  branchConnections,
  fetchBranchCompanyCurrency,
  fetchSalesReport,
  validateSalesFilters,
  type ErpConnection,
} from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { amount, change, invoiceSummary, previous, top, type Invoice, type Range } from "./sales-command";
import type { ReportExport } from "./whatsapp-report-export";

// Stable ordering and a final empty page also handle sites that cap page size.
async function records<T>(
  config: ErpConnection,
  range: Range,
  kind: "Sales Invoice" | "Payment Entry",
  signal: AbortSignal,
  deadline: number,
) {
  const payment = kind === "Payment Entry";
  const fields = payment
    ? ["base_received_amount"]
    : ["posting_date", "customer", "customer_name", "is_return", "base_net_total"];
  const filters = [
    ["company", "=", config.company],
    ["docstatus", "=", 1],
    ["posting_date", "between", [range.from, range.to]],
  ];
  if (payment) filters.push(["payment_type", "=", "Receive"], ["party_type", "=", "Customer"]);
  const rows = new Map<string, T>();
  for (let page = 0; page <= 200; page++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error("Sales deadline");
    signal.throwIfAborted();
    const { data } = await stockRequest(
      config,
      "/api/resource/" + encodeURIComponent(kind),
      {
        fields: JSON.stringify(["name", ...fields]),
        filters: JSON.stringify(filters),
        order_by: "name asc",
        limit_start: String(rows.size),
        limit_page_length: "500",
      },
      Math.min(30000, remaining),
    );
    if (!Array.isArray(data)) throw Error("Invalid page");
    if (!data.length) return [...rows.values()];
    for (const row of data) {
      if (!row.name || rows.has(row.name) || rows.size >= 100000) throw Error("Incomplete result");
      rows.set(row.name, row);
    }
  }
  throw Error("Incomplete result");
}

async function optional<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch {
    return null;
  }
}

export async function commandSales(
  config: ErpConnection,
  range: Range,
  signal: AbortSignal,
  deadline = Infinity,
) {
  const invoices = (dates: Range) => records<Invoice>(config, dates, "Sales Invoice", signal, deadline);
  const [bills, payments] = await Promise.all([
    optional(async () => {
      const current = await invoices(range);
      // A malformed prior period must not invalidate the current period.
      const comparison = await optional(async () =>
        invoiceSummary(current, await invoices(previous(range)), range),
      );
      const bills = comparison ?? invoiceSummary(current, null, range);
      const returnValue = current.reduce(
        (sum, row) => (amount(row.is_return) ? sum - amount(row.base_net_total) : sum),
        0,
      );
      return { ...bills, returns: current.length - bills.invoices, returnValue };
    }),
    optional(async () => {
      const receipts = await records<{ base_received_amount: number }>(
        config,
        range,
        "Payment Entry",
        signal,
        deadline,
      );
      return receipts.reduce((n, r) => n + amount(r.base_received_amount), 0);
    }),
  ]);
  return { bills, payments };
}

export function commandItems(branch: string, range: Range) {
  return optional(async () => {
    const { rows } = await fetchSalesReport(
      { branch, ...range, group: "Item", measure: "Value" },
      { skipQuantities: true },
    );
    return top(
      rows
        .filter((r) => !Number(r.indent) && r.entity)
        .map((r) => ({ name: String(r.entity_name || r.entity), value: amount(r.total) })),
    );
  });
}

type Result = Awaited<ReturnType<typeof commandSales>> & {
  name: string;
  currency: string | null;
  items: Awaited<ReturnType<typeof commandItems>>;
};

const format = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
function growth(sales: number, prior: number | null) {
  const percent = prior === null ? null : change(sales, prior);
  return percent === null ? null : format.format(percent) + "%";
}

function describe(group: Result[]) {
  const bills = group.flatMap((r) => (r.bills ? [r.bills] : []));
  const payments = group.flatMap((r) => (r.payments === null ? [] : [r.payments]));
  const paired = bills.filter((b) => b.previous !== null);
  const pct = growth(
    paired.reduce((n, b) => n + b.sales, 0),
    paired.reduce((n, b) => n + b.previous!, 0),
  );
  const coverage = (n: number) => (n === group.length ? "" : " (" + n + "/" + group.length + ")");
  const parts = [];
  if (bills.length) {
    parts.push(
      "صافي المبيعات " + format.format(bills.reduce((n, b) => n + b.sales, 0)) + coverage(bills.length),
    );
    parts.push("النمو " + (pct ?? "—") + coverage(paired.length));
    parts.push("الفواتير " + bills.reduce((n, b) => n + b.invoices, 0));
    const count = bills.reduce((n, b) => n + b.returns, 0);
    parts.push(
      "المرتجعات " + count + " بقيمة " + format.format(bills.reduce((n, b) => n + b.returnValue, 0)),
    );
  }
  if (payments.length)
    parts.push("المقبوضات " + format.format(payments.reduce((n, p) => n + p, 0)) + coverage(payments.length));
  return parts.join(" • ") || "البيانات غير متاحة";
}

export async function centerSales(ids: string[], from: string, to: string): Promise<ReportExport> {
  const range = { from, to };
  validateSalesFilters({ ...range, group: "Item", measure: "Value" });
  const branches = [...new Set(ids)];
  if (!branches.length) throw Error("اختر فرعاً للمقارنة.");
  const configs = await branchConnections();
  const deadline = Date.now() + 60000;
  const signal = AbortSignal.timeout(60000);
  const results: Result[] = branches.map((id) => ({
    name: configs.find((c) => c.id === id)?.name || id,
    currency: null,
    bills: null,
    payments: null,
    items: null,
  }));

  // Two branches at a time. Finish core metrics before starting optional analytics.
  async function run(work: (config: ErpConnection, result: Result) => Promise<void>) {
    const queue = branches.entries();
    async function worker() {
      for (const [i, id] of queue) {
        if (signal.aborted || Date.now() >= deadline) return;
        const config = configs.find((c) => c.id === id);
        if (config?.company && config.url && config.key && config.secret) await work(config, results[i]);
      }
    }
    await Promise.all([worker(), worker()]);
  }
  await run(async (config, result) => {
    const [currency, data] = await Promise.all([
      optional(() => fetchBranchCompanyCurrency(config.id)),
      commandSales(config, range, signal, deadline),
    ]);
    Object.assign(result, data, { currency });
  });
  await run(async (config, result) => {
    if (result.bills?.invoices) result.items = await commandItems(config.id, range);
  });

  const currencies = [...new Set(results.map((r) => r.currency))];
  const summary: string[] = [];
  const ordered: Result[] = [];
  for (const currency of currencies) {
    const group = results.filter((r) => r.currency === currency);
    if (currency) {
      group.sort((a, b) => (b.bills?.sales ?? -Infinity) - (a.bills?.sales ?? -Infinity));
      summary.push(currency + " • " + describe(group));
    }
    for (const r of group) {
      if (!currency) {
        summary.push(r.name + " • عملة غير معروفة • " + describe([r]));
      } else if (results.length > 1) {
        const pct = r.bills && growth(r.bills.sales, r.bills.previous);
        const net = r.bills ? format.format(r.bills.sales) + " " + currency : "المبيعات غير متاحة";
        summary.push(r.name + " • " + net + (pct ? " (" + pct + ")" : ""));
      }
    }
    ordered.push(...group);
  }
  if (ordered.length === 1) {
    const buyer = ordered[0].bills?.buyers[0];
    const item = ordered[0].items?.[0];
    if (buyer) summary.push("أعلى عميل • " + buyer.name + " • " + format.format(buyer.value));
    if (item) summary.push("أعلى صنف • " + item.name + " • " + format.format(item.value));
  }
  const partial = ordered.filter(
    (r) => !r.currency || r.bills?.previous == null || r.payments === null || (r.bills.invoices && !r.items),
  );
  if (partial.length) summary.push("بيانات جزئية • " + partial.map((r) => r.name).join("، "));
  const chart =
    currencies.length === 1 && currencies[0]
      ? ordered.flatMap((r) => (r.bills ? [{ label: r.name, value: r.bills.sales }] : []))
      : [];
  const prior = previous(range);
  return {
    key: "center_sales",
    branchId: branches.length === 1 ? branches[0] : "holding",
    title: "مركز قيادة المبيعات",
    branch: results.map((r) => r.name).join("، "),
    period: from + " – " + to,
    source: "ERPNext",
    updatedAt: new Date().toISOString(),
    summary,
    ...(chart.length ? { chart } : {}),
    columns: [
      "الفرع",
      "العملة",
      "صافي المبيعات",
      "الصافي السابق",
      "النمو",
      "المقبوضات",
      "الفواتير",
      "قيمة المرتجعات",
      "عدد المرتجعات",
      "العملاء",
    ],
    rows: ordered.map(({ name, currency, bills: b, payments }) => [
      name,
      currency,
      b?.sales ?? null,
      b?.previous ?? null,
      b && growth(b.sales, b.previous),
      payments,
      b?.invoices ?? null,
      b?.returnValue ?? null,
      b?.returns ?? null,
      b?.customers ?? null,
    ]),
    sections: (["buyers", "items"] as const)
      .map((kind) => ({
        title: kind === "buyers" ? "أبرز العملاء لكل فرع" : "أبرز الأصناف لكل فرع",
        columns: ["الفرع", "العملة", kind === "buyers" ? "العميل" : "الصنف", "صافي المبيعات"],
        rows: ordered.flatMap((r) => {
          const entries = kind === "buyers" ? r.bills?.buyers : r.items;
          return (entries ?? []).map((e) => [r.name, r.currency, e.name, e.value]);
        }),
      }))
      .filter((section) => section.rows.length),
    notes: [
      "المقارنة مع " +
        prior.from +
        " – " +
        prior.to +
        " للفروع المتاحة في الفترتين. يتطلب النمو صافي مبيعات سابقاً موجباً.",
      "المبيعات بعد المرتجعات وقبل الضريبة. المقبوضات من سندات استلام العملاء. الكسور بين قوسين تبيّن تغطية الفروع.",
    ],
  };
}
