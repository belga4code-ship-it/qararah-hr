import "server-only";
import { branchConnections } from "./erpnext-sales";

export type DebtRow = {
  id: string; name: string; group: string; currency: string; balance: number;
  yearOpening?: number | null; yearPurchases?: number | null;
  phone: string | null;
  customerCode: string; sales: number; active: boolean;
  lastPayment: string | null; lastAmount: number | null; daysSincePayment: number | null;
  overdue: number | null; age: number | null; aging: { days: number; amount: number }[];
};
export type DirectoryCustomer = { code: string; name: string; group: string; phone: string | null; enabled: boolean; active: boolean; sales: number; balance: number; currency: string };
export type CustomerCredit = { id: string; name: string; group: string; currency: string; balance: number };
export type DebtReport = { rows: DebtRow[]; customerCredits: CustomerCredit[]; customers: DirectoryCustomer[]; date: string; branch: string; branchId: string; fetchedAt: string; agingAvailable: boolean; activityAvailable: boolean; directoryAvailable?: boolean };

export async function fetchDebts(branch: string, date: string, options: {
  onLedgerBalance?: (code: string, group: string, currency: string, balance: number) => void;
  reader?: import("./manager-debt-read").DebtReader; balancesOnly?: boolean; skipAging?: boolean; classificationGroups?: string[] | "all" } = {}): Promise<DebtReport> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) throw new Error("تاريخ التقرير غير صحيح.");
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.key || !config.secret) throw new Error("اتصال الفرع غير مهيأ.");
  const base = new URL(config.url);
  if (base.protocol !== "https:" || base.username || base.password) throw new Error("عنوان الاتصال غير صالح.");
  async function run(name: string, filters: Record<string, unknown>) {
    const url = new URL("/api/method/frappe.desk.query_report.run", base);
    url.searchParams.set("report_name", name);
    url.searchParams.set("ignore_prepared_report", "1");
    url.searchParams.set("filters", JSON.stringify({ company: config!.company, ...filters }));
    const response = await (options.reader ?? fetch)(url, {
      headers: { Authorization: `token ${config!.key}:${config!.secret}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error(`تعذر تشغيل تقرير الذمم (HTTP ${response.status}).`);
    const body = await response.json();
    if (!Array.isArray(body.message?.result)) throw new Error("استجابة تقرير الذمم غير صالحة.");
    return body.message.result as Record<string, unknown>[];
  }
  const ledger = await run("Garrara Customer Ledger Summary", { from_date: date.slice(0, 4) + "-01-01", to_date: date });
  let aging: Record<string, unknown>[] = [];
  let agingAvailable = !options.skipAging;
  if (agingAvailable) try {
    aging = await run("Accounts Receivable", {
      report_date: date, ageing_based_on: "Due Date", calculate_ageing_with: "Report Date",
      range: "30,60,90,120", party_type: "Customer",
    });
  } catch { agingAvailable = false; }
  let activeCodes = new Set<string>();
  let activityAvailable = !options.balancesOnly;
  const activityStart = new Date(date);
  activityStart.setUTCDate(activityStart.getUTCDate() - 90);
  if (activityAvailable) try {
    const activity = await run("Sales Analytics", {
      from_date: activityStart.toISOString().slice(0, 10), to_date: date,
      tree_type: "Customer", doc_type: "Sales Invoice", value_quantity: "Value",
      range: "Monthly", curves: "all",
    });
    activeCodes = new Set(activity.filter(row => Number(row.total) > 0).map(row => String(row.entity)));
  } catch { activityAvailable = false; }
  const rows = new Map<string, DebtRow>();
  const customerCredits: CustomerCredit[] = [];
  const customerCodeByCreditId = new Map<string, string>();
  const ledgerByCustomer = new Map<string, { sales: number; balance: number; currency: string }>();
  const days = (value: unknown) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const difference = (Date.parse(date) - Date.parse(value)) / 86400000;
    return Number.isFinite(difference) && difference >= 0 ? Math.floor(difference) : null;
  };
  function ledgerValue(row: Record<string, unknown>, key: string) {
    const value = row[key + "_in_account_currency"] ?? row[key];
    return value != null && String(value).trim() && Number.isFinite(Number(value)) ? Number(value) : null;
  }
  for (const row of ledger) {
    const balance = Number(row.closing_balance_in_account_currency ?? row.closing_balance);
    const currency = String(row.account_currency || row.currency || "عملة غير محددة");
    if (options.onLedgerBalance && row.party) {
      // Preserve explicit zero and credit balances before the debtor-only filter.
      const closing = ledgerValue(row, "closing_balance");
      if (closing != null) options.onLedgerBalance(String(row.party), String(row.customer_group || ""), currency, closing);
    }
    if (row.party) ledgerByCustomer.set(String(row.party), {
      sales: Number(row.invoiced_amount) || 0, balance: Number.isFinite(balance) ? balance : 0,
      currency,
    });
    if (!row.party || !Number.isFinite(balance) || balance === 0) continue;
    const id = String(row.party) + "|" + currency;
    if (balance < 0) {
      customerCredits.push({ id, name: String(row.customer_name || row.party_name || row.party),
        group: String(row.customer_group || "غير محدد"), currency, balance: -balance });
      customerCodeByCreditId.set(id, String(row.party));
      continue;
    }
    const lastPayment = typeof row.latest_payment_date === "string" ? row.latest_payment_date : null;
    rows.set(id, { id,
      ...(options.classificationGroups === "all" ? {
        yearOpening: ledgerValue(row, "opening_balance"),
        yearPurchases: ledgerValue(row, "invoiced_amount"),
      } : {}),
      name: String(row.customer_name || row.party_name || row.party), phone: null,
      customerCode: String(row.party), sales: Number(row.invoiced_amount) || 0, active: activeCodes.has(String(row.party)),
      group: String(row.customer_group || "غير محدد"), currency, balance,
      lastPayment, lastAmount: row.latest_payment_amount == null ? null : Number(row.latest_payment_amount),
      daysSincePayment: days(lastPayment), overdue: agingAvailable ? 0 : null, age: null, aging: [] });
  }
  const customers: DirectoryCustomer[] = [];
  const customerGroups = new Map<string, string>();
  let phoneOffset = 0;
  const groups = options.classificationGroups;
  while (!options.balancesOnly || groups !== undefined) {
    const url = new URL("/api/resource/Customer", base);
    url.searchParams.set("fields", JSON.stringify(groups ? ["name", "customer_group"] : ["name", "customer_name", "customer_group", "disabled", "mobile_no"]));
    if (groups) {
      if (groups !== "all") url.searchParams.set("filters", JSON.stringify([["customer_group", "in", groups]]));
      url.searchParams.set("order_by", "name asc");
    }
    url.searchParams.set("limit_page_length", "500");
    url.searchParams.set("limit_start", String(phoneOffset));
    const response = await (options.reader ?? fetch)(url, {
      headers: { Authorization: `token ${config.key}:${config.secret}` },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw new Error("تعذر قراءة أرقام العملاء.");
    const body = await response.json();
    if (!Array.isArray(body.data)) throw new Error("بيانات العملاء غير صالحة.");
    for (const customer of body.data) {
      const code = String(customer.name);
      const debt = ledgerByCustomer.get(code);
      const customerGroup = String(customer.customer_group || "").trim();
      if (groups && (!customer.name || (groups !== "all" && !groups.includes(customerGroup)) || customerGroups.has(code))) throw Error("تعذر التحقق من مجموعات المديونية.");
      if (groups || customerGroup) customerGroups.set(code, customerGroup);
      if (groups) continue;
      customers.push({ code, name: String(customer.customer_name || code), group: customerGroup || "غير محدد",
        phone: customer.mobile_no ? String(customer.mobile_no) : null, enabled: !Number(customer.disabled),
        active: activeCodes.has(code), sales: debt?.sales ?? 0, balance: debt?.balance ?? 0, currency: debt?.currency ?? "" });
    }
    if (!body.data.length || (!groups && body.data.length < 500)) break;
    phoneOffset += body.data.length;
  }
  const phones = new Map(customers.map(customer => [customer.code, customer.phone]));
  for (const row of rows.values()) {
    row.phone = phones.get(row.customerCode) ?? null;
    row.group = customerGroups.get(row.customerCode) || row.group;
  }
  for (const credit of customerCredits)
    credit.group = customerGroups.get(customerCodeByCreditId.get(credit.id) || "") || credit.group;
  for (const row of aging) {
    const id = String(row.party) + "|" + String(row.currency || "");
    const target = rows.get(id);
    if (!target) continue;
    const age = Number(row.age);
    const amount = Number(row.outstanding);
    if (Number.isFinite(age) && age > 0 && Number.isFinite(amount) && amount > 0) {
      target.aging.push({ days: age, amount });
      target.overdue = (target.overdue ?? 0) + amount;
      target.age = Math.max(target.age ?? 0, age);
    }
  }
  return { rows: [...rows.values()], customerCredits, customers, date, branch: config.name, branchId: branch,
    fetchedAt: new Date().toISOString(), agingAvailable, activityAvailable, directoryAvailable: !options.balancesOnly };
}
