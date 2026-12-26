import { qararahReportReader } from "@/lib/qararah-report-access";
import {
  branchConnections,
  fetchBranchCompanyCurrency,
  validateSalesFilters,
} from "@/lib/erpnext-sales";
import { commandSales, commandItems } from "@/lib/whatsapp-center-sales";
import { financialReport } from "@/lib/erp-financial";
import { fetchDebts } from "@/lib/erpnext-debts";
import { tripoliDate } from "@/lib/qararah-exchange";
import type { InventoryAnalysis } from "@/lib/inventory-analysis";
import { amount, top, type Report } from "@/lib/sales-command";

export const maxDuration = 240;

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
    const { bills, payments } = await commandSales(config, range, request.signal);
    return Response.json({ currency, bills, payments }, { headers });
  }
  if (q.get("part") !== "analysis") return Response.json({ error: "طلب غير صالح" }, { status: 400 });
  const [items, profit] = await Promise.all([
    commandItems(branch, range),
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
