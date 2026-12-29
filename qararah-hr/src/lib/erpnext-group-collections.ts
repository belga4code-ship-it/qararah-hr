import { debtInvoiceCounts, debtHistory, type DebtHistory } from "./customer-debt-history";
import "server-only";
import { branchConnections } from "./erpnext-sales";
import { tripoliDate } from "./qararah-exchange";
import { analyzeCustomerCollectionDetails, type CustomerCollectionDetail } from "./customer-group-detail";
import { customerGroupPeriod } from "./whatsapp-report-metrics";
import { analyzeAnnualCustomers, analyzeCustomerGroupCollections, type CollectionLedgerRow, type CollectionMonthInput,
  type CollectionReceipt } from "./customer-group-collections";

export type CustomerGroupCollectionsReport = ReturnType<typeof analyzeCustomerGroupCollections> & {
  history?: DebtHistory[];
  invoiceCounts?: (number | null)[];
  branch: string; branchId: string; company: string; year: number; asOf: string;
  fetchedAt: string; receiptsAvailable: boolean; receiptSource: string; customerDetails?: CustomerCollectionDetail[];
};

export async function fetchCustomerGroupCollections(branch: string, year: number, selectedMonth: number | null = null, options: { asOf?: string; from?: string; includeCustomers?: boolean; byCustomer?: boolean; historyLimit?: 20 | 100 } = {}): Promise<CustomerGroupCollectionsReport> {
  const current = tripoliDate();
  const currentYear = Number(current.slice(0, 4));
  if (!Number.isInteger(year) || year < 2000 || year > currentYear) throw new Error("اختر سنة صحيحة حتى السنة الحالية.");
  const config = (await branchConnections()).find(item => item.id === branch);
  if (!config?.company || !config.key || !config.secret || !config.url)
    throw new Error("ربط ERPNext لهذا الفرع غير مهيأ.");
  const base = new URL(config.url);
  if (base.protocol !== "https:" || base.username || base.password) throw new Error("عنوان ERPNext غير صالح.");
  const authorization = `token ${config.key}:${config.secret}`;
  const company = config.company;
  const period = customerGroupPeriod(current, year, selectedMonth);
  const from = options.from || period.from;
  const asOf = options.asOf || period.to;
  const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
  if (!validDate(from) || !validDate(asOf) || asOf < from || asOf > current ||
      (!options.from && (asOf < period.from || asOf > period.to)) ||
      (options.from && (Number(from.slice(0, 4)) !== year || Date.parse(asOf) - Date.parse(from) > 366 * 86400000)))
    throw new Error("تاريخ نهاية المقارنة غير صالح.");
  const months: { month: string; from: string; to: string }[] = [];
  for (let cursor = new Date(`${from.slice(0, 7)}-01T00:00:00Z`); cursor.toISOString().slice(0, 7) <= asOf.slice(0, 7); cursor.setUTCMonth(cursor.getUTCMonth() + 1)) {
    const month = cursor.toISOString().slice(0, 7);
    const last = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    months.push({ month, from: `${month}-01` < from ? from : `${month}-01`, to: last < asOf ? last : asOf });
  }
  async function request(url: URL, timeout = 90000) {
    const response = await fetch(url, { headers: { Authorization: authorization }, cache: "no-store",
      redirect: "error", signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`ERPNext رفض قراءة بيانات التقرير (HTTP ${response.status}).`);
    return response.json() as Promise<Record<string, unknown>>;
  }
  async function ledger(from: string, to: string) {
    const url = new URL("/api/method/frappe.desk.query_report.run", base);
    url.searchParams.set("report_name", "Garrara Customer Ledger Summary");
    url.searchParams.set("ignore_prepared_report", "1");
    url.searchParams.set("filters", JSON.stringify({ company, from_date: from, to_date: to }));
    const body = await request(url);
    const result = (body.message as { result?: unknown } | undefined)?.result;
    if (!Array.isArray(result)) throw new Error(`كشف العملاء للفترة ${from} — ${to} غير مكتمل.`);
    return result as CollectionLedgerRow[];
  }
  async function customers() {
    const directory = new Map<string, string>();
    for (let offset = 0; offset < 20000; offset += 500) {
      const url = new URL("/api/resource/Customer", base);
      url.searchParams.set("fields", JSON.stringify(options.byCustomer ? ["name", "customer_name"] : ["name", "customer_group"]));
      url.searchParams.set("limit_page_length", "500");
      url.searchParams.set("limit_start", String(offset));
      const body = await request(url);
      if (!Array.isArray(body.data)) throw new Error("دليل مجموعات العملاء غير متاح.");
      for (const customer of body.data as Record<string, unknown>[]) {
        const code = String(customer.name || "").trim();
        const label = String((options.byCustomer ? customer.customer_name : customer.customer_group) || "").trim();
        if (code && label) directory.set(code, label);
      }
      if (body.data.length < 500) return directory;
    }
    throw new Error("دليل العملاء تجاوز حد القراءة؛ لا يُستخدم تقرير ناقص.");
  }
  async function receipts() {
    const rows: CollectionReceipt[] = [];
    for (let offset = 0; offset < 30000; offset += 500) {
      const url = new URL("/api/resource/Payment%20Entry", base);
      url.searchParams.set("fields", JSON.stringify(["name", "party", "posting_date", "paid_amount",
        "paid_from_account_currency", "docstatus"]));
      url.searchParams.set("filters", JSON.stringify([["company", "=", company],
        ["posting_date", ">=", from], ["posting_date", "<=", asOf],
        ["payment_type", "=", "Receive"], ["party_type", "=", "Customer"], ["docstatus", "=", 1]]));
      url.searchParams.set("limit_page_length", "500");
      url.searchParams.set("limit_start", String(offset));
      url.searchParams.set("order_by", "posting_date asc, name asc");
      const body = await request(url);
      if (!Array.isArray(body.data)) throw new Error("إيصالات القبض غير مكتملة.");
      for (const row of body.data as Record<string, unknown>[]) {
        const paid = Number(row.paid_amount);
        const date = String(row.posting_date || "");
        if (!row.name || !row.party || !/^20\d{2}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(paid))
          throw new Error("إيصال قبض يحتوي بيانات ناقصة؛ لا يُستخدم مجموع تحصيل غير موثوق.");
        rows.push({ name: String(row.name), party: String(row.party), posting_date: date,
          paid_amount: paid, paid_from_account_currency: String(row.paid_from_account_currency || "") });
      }
      if (body.data.length < 500) return rows;
    }
    throw new Error("إيصالات القبض تجاوزت حد القراءة؛ لا يُستخدم مجموع ناقص.");
  }
  const snapshotsPromise = (async () => {
    const snapshots: CollectionMonthInput[] = [];
    for (let offset = 0; offset < months.length; offset += 3) {
      const batch = await Promise.all(months.slice(offset, offset + 3).map(async month => ({
        month: month.month, to: month.to, rows: await ledger(month.from, month.to),
      })));
      snapshots.push(...batch);
    }
    return snapshots;
  })();
  const [directory, receiptResult, snapshots] = await Promise.all([customers(), receipts().then(data => ({ data, error: "" }))
    .catch(error => ({ data: null, error: error instanceof Error ? error.message : "تعذر قراءة إيصالات القبض." })),
  snapshotsPromise]);
  const analyze = options.byCustomer ? analyzeAnnualCustomers : analyzeCustomerGroupCollections;
  const analyzed = analyze(snapshots, receiptResult.data, directory);
  if (receiptResult.error) analyzed.warnings.push(receiptResult.error);
  if (!options.byCustomer) analyzed.warnings.push("تجميع المجموعة حسب دليل العملاء الحالي؛ تغيير مجموعة العميل تاريخيًا قد يغير المقارنة.");
  analyzed.warnings.push("الحركات الأخرى والفروقات قيم مشتقة للمطابقة وليست تصنيفًا للمستندات؛ راجع القيود لمعرفة نوع كل حركة.");
  const [history, invoiceCounts] = await Promise.all([
    options.byCustomer && options.historyLimit
      ? debtHistory(analyzed.rows, receiptResult.data, company, asOf, base, request, options.historyLimit) : undefined,
    options.byCustomer && options.historyLimit === 100
      ? debtInvoiceCounts(analyzed.rows, company, from, asOf, base, request) : undefined,
  ]);
  return { ...analyzed, history, invoiceCounts, ...(options.includeCustomers && !options.byCustomer ? { customerDetails: analyzeCustomerCollectionDetails(snapshots, receiptResult.data, directory) } : {}),
    branch: config.name, branchId: branch, company, year, asOf,
    fetchedAt: new Date().toISOString(), receiptsAvailable: receiptResult.data !== null,
    receiptSource: "Payment Entry · Receive · Customer" };
}
