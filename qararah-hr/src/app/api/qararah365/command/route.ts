import { qararahReportReader } from "@/lib/qararah-report-access";
import {
  branchConnections,
  type ErpConnection,
  fetchBranchCompanyCurrency,
  fetchSalesReport,
  validateSalesFilters,
} from "@/lib/erpnext-sales";
import { stockRequest } from "@/lib/erpnext-stock";
import { financialReport } from "@/lib/erp-financial";
import { fetchDebts } from "@/lib/erpnext-debts";
import { tripoliDate } from "@/lib/qararah-exchange";
import type { InventoryAnalysis } from "@/lib/inventory-analysis";
import { amount, previous, invoiceSummary, top, type Invoice, type Range, type Report } from "@/lib/sales-command";

export const maxDuration = 240;

// Stable ordering and a final empty page also handle sites that cap page size.
async function records<T>(
  config: ErpConnection,
  range: Range,
  kind: "Sales Invoice" | "Payment Entry",
  signal: AbortSignal,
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
  for (;;) {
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
      30000,
    );
    if (!Array.isArray(data)) throw Error("Invalid page");
    if (!data.length) return [...rows.values()];
    for (const row of data) {
      if (!row.name || rows.has(row.name) || rows.size >= 100000) throw Error("Incomplete result");
      rows.set(row.name, row);
    }
  }
}

async function optional<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  const access = await qararahReportReader();
  if (!access) return Response.json({ error: "غير مصرح" }, { status: 403 });
  const q = new URL(request.url).searchParams;
  const branch = q.get("branch") || "",
    from = q.get("from") || "",
    to = q.get("to") || "";
  const range = { from, to };
  try {
    validateSalesFilters({ branch, from, to, group: "Item", measure: "Value" });
    if (to > tripoliDate() || from < "1900-01-01") throw Error();
  } catch {
    return Response.json({ error: "فترة غير صالحة" }, { status: 400 });
  }
  const config = (await branchConnections()).find((c) => c.id === branch);
  if (!config?.company || !config.key || !config.secret || !config.url)
    return Response.json({ error: "الفرع غير مهيأ" }, { status: 400 });
  const headers = { "Cache-Control": "private, no-store" };
  let currency = await fetchBranchCompanyCurrency(branch);
  const company = config.company;
  if (q.get("part") === "sales") {
    const invoices = (dates: Range) => records<Invoice>(config, dates, "Sales Invoice", request.signal);
    const [bills, payments] = await Promise.all([
      optional(async () => {
        const current = await invoices(range);
        const before = await optional(() => invoices(previous(range)));
        return invoiceSummary(current, before, range);
      }),
      optional(async () => {
        const receipts = await records<{ base_received_amount: number }>(
          config,
          range,
          "Payment Entry",
          request.signal,
        );
        return receipts.reduce((n, r) => n + amount(r.base_received_amount), 0);
      }),
    ]);
    return Response.json({ currency, bills, payments }, { headers });
  }
  if (q.get("part") !== "analysis") return Response.json({ error: "طلب غير صالح" }, { status: 400 });
  const [items, profit] = await Promise.all([
    optional(async () => {
      const { rows } = await fetchSalesReport(
        { branch, from, to, group: "Item", measure: "Value" },
        { skipQuantities: true },
      );
      return top(
        rows
          .filter((r) => !Number(r.indent) && r.entity)
          .map((r) => ({ name: String(r.entity_name || r.entity), value: amount(r.total) })),
      );
    }),
    optional(async () => {
      const { summary } = await financialReport(branch, company, from, to);
      const net = summary.find((r) => /net\s+(profit|loss)|صافي\s+(الربح|الأرباح|الخسار)/i.test(r.label));
      if (!currency && net && /^[A-Z]{3}$/.test(net.currency)) currency = net.currency;
      if (!net || (net.currency && net.currency !== currency)) return null;
      return /net loss|صافي الخسار/i.test(net.label) ? -Math.abs(net.value) : net.value;
    }),
  ]);
  const [debts, stock] = await Promise.all([
    optional(async () => {
      if (!currency) return null;
      const report = await fetchDebts(branch, to, { balancesOnly: true });
      const rows = report.rows.filter((r) => r.currency.toUpperCase() === currency);
      const otherCurrencies = rows.length !== report.rows.length;
      if (otherCurrencies && !rows.length) return null;
      return {
        total: rows.reduce((n, r) => n + r.balance, 0),
        otherCurrencies,
        late: report.agingAvailable
          ? top(
              rows.map((r) => ({ name: r.name, value: r.overdue ?? 0 })),
              5,
            )
          : null,
      };
    }),
    optional(async () => {
      const { data, error } = await access.supabase
        .from("qararah365_inventory_reports")
        .select("period_to,report")
        .contains("branch_ids", [branch])
        .eq("status", "approved")
        .lte("period_to", to)
        .order("period_to", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data) return null;
      const source = data.report as InventoryAnalysis;
      if (source.summary.partial) return null;
      const rows = source.items.filter((i) => i.branchId === branch);
      if (!rows.length) return null;
      return {
        date: data.period_to,
        stagnant: rows
          .filter((i) => i.valueIncluded && ["severe", "stagnant"].includes(i.status))
          .reduce((n, r) => n + amount(r.value), 0),
        short: rows
          .filter((i) => i.qty <= 0 && (i.netSold ?? 0) > 0)
          .slice(0, 3)
          .map((i) => i.name || i.code),
      };
    }),
  ]);
  return Response.json(
    { currency, items, profit, debts, stock } satisfies Pick<
      Report,
      "currency" | "items" | "profit" | "debts" | "stock"
    >,
    { headers },
  );
}
