import { qararahReportReader } from "@/lib/qararah-report-access";
import { branchConnections, fetchBranchCompanyCurrency, validateSalesFilters } from "@/lib/erpnext-sales";
import { commandSales, commandItems } from "@/lib/whatsapp-center-sales";
import { financialReport } from "@/lib/erp-financial";
import { splitDebts, specialGroups } from "@/lib/command-debt";
import { fetchDebts } from "@/lib/erpnext-debts";
import { tripoliDate } from "@/lib/qararah-exchange";
import type { InventoryAnalysis } from "@/lib/inventory-analysis";
import { stockRequest } from "@/lib/erpnext-stock";
import { amount, latestReceipt, type Report, type Debtor } from "@/lib/sales-command";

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
  const fields = q.get("fields")?.split(",").filter(Boolean);
  const needs = (field: string) => !fields?.length || fields.includes(field);
  const [items, profit] = await Promise.all([
    needs("items") ? commandItems(branch, range) : null,
    !needs("profit") ? null : optional(async () => {
      const { summary } = await financialReport(branch, company, from, to);
      const net = summary.find((r) => /net\s+(profit|loss)|صافي\s+(الربح|الأرباح|الخسار)/i.test(r.label));
      if (!currency && net && /^[A-Z]{3}$/.test(net.currency)) currency = net.currency;
      if (!net || (net.currency && net.currency !== currency)) return null;
      return /net loss|صافي الخسار/i.test(net.label) ? -Math.abs(net.value) : net.value;
    }),
  ]);
  const [debts, stock] = await Promise.all([
    !needs("debts") ? null : optional(async () => {
      if (!currency) return null;
      const date = tripoliDate();
      const report = await fetchDebts(branch, date, { balancesOnly: true, skipAging: true, classificationGroups: specialGroups });
      const debits = report.rows.filter((r) => r.currency.toUpperCase() === currency);
      const credits = report.customerCredits.filter((r) => r.currency.toUpperCase() === currency);
      const otherCurrencies = debits.length !== report.rows.length || credits.length !== report.customerCredits.length;
      const { customers: rows, breakdown } = splitDebts(branch, debits, credits);
      if (otherCurrencies && !debits.length && !credits.length) return null;
      // The combined top ten can only contain customers from each branch's top ten.
      const leaders = rows.sort((a, b) => b.balance - a.balance).slice(0, 10);
      let purchaseFailed = false, paymentFailed = false;
      const customers: Debtor[] = [];
      const deadline = Date.now() + 60000;
      async function latest() {
        while (leaders.length) {
          const { customerCode, name, balance } = leaders.shift()!;
          const customer: Debtor = { customerCode, name, balance, lastPayment: null, lastAmount: null, daysSincePayment: null, purchase: null };
          customers.push(customer);
          const receipt = async () => {
            try {
              if (request.signal.aborted || Date.now() >= deadline) throw Error();
              const { data } = await stockRequest(config!, "/api/resource/Payment%20Entry", {
                fields: JSON.stringify(["posting_date", "paid_amount", "paid_from_account_currency"]),
                filters: JSON.stringify([["company", "=", company], ["docstatus", "=", 1],
                  ["party_type", "=", "Customer"], ["party", "=", customerCode], ["payment_type", "=", "Receive"],
                  ["paid_from_account_currency", "=", currency], ["posting_date", "<=", date]]),
                order_by: "posting_date desc, creation desc, name desc", limit_page_length: "1",
              }, Math.min(15000, Math.max(1, deadline - Date.now())));
              Object.assign(customer, latestReceipt(data, currency!, date));
            } catch { paymentFailed = true; }
          };
          const purchase = async () => { try {
            if (request.signal.aborted || Date.now() >= deadline) throw Error();
            const { data } = await stockRequest(
              config!,
              "/api/resource/Sales%20Invoice",
              {
                fields: JSON.stringify(["posting_date", "base_grand_total"]),
                filters: JSON.stringify([
                  ["company", "=", company],
                  ["docstatus", "=", 1],
                  ["customer", "=", customerCode],
                  ["is_return", "=", 0],
                  ["posting_date", "<=", date],
                ]),
                order_by: "posting_date desc, posting_time desc, creation desc, name desc",
                limit_page_length: "1",
              },
              Math.min(10000, Math.max(1, deadline - Date.now())),
            );
            if (!Array.isArray(data)) throw Error();
            if (!data.length) return;
            const invoice = data[0];
            const value = Number(invoice.base_grand_total);
            if (
              !invoice.posting_date ||
              invoice.posting_date > date ||
              invoice.base_grand_total == null ||
              !Number.isFinite(value)
            )
              throw Error();
            customer.purchase = { date: invoice.posting_date, amount: value };
          } catch {
            purchaseFailed = true;
          } };
          await Promise.all([receipt(), purchase()]);
        }
      }
      await Promise.all([latest(), latest(), latest(), latest()]);
      return { breakdown, total: rows.reduce((n, r) => n + r.balance, 0), otherCurrencies, customers, date, purchaseFailed, paymentFailed };
    }),
    !needs("stock") ? null : optional(async () => {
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
