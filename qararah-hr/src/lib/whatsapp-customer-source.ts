import "server-only";
import { stockRequest } from "./erpnext-stock";
import type { ErpConnection } from "./erpnext-sales";
import { amount, shift } from "./sales-command";
import { money, type Receipt, type Sale } from "./whatsapp-customer-events";
type Filter = [string, string, string | number];
const invoice = "Sales Invoice",
  payment = "Payment Entry";
const salesFields = [
  "customer",
  "customer_name",
  "customer_group",
  "grand_total",
  "currency",
  "outstanding_amount",
  "party_account_currency",
];
const paymentFields = ["party", "party_name", "paid_amount", "paid_from_account_currency"];
export function customerSource(c: ErpConnection, today: string) {
  async function list(type: string, fields: string[], filters: Filter[], first = false) {
    const seen = new Set<string>();
    const result: Record<string, string>[] = [];
    for (let page = 0; page < 60; page++) {
      const response = await stockRequest(
        c,
        "/api/resource/" + encodeURIComponent(type),
        {
          fields: JSON.stringify(["name", "posting_date", ...fields]),
          filters: JSON.stringify([
            ["company", "=", c.company],
            ["docstatus", "=", 1],
            ["posting_date", "<=", today],
            ...(type === invoice
              ? [["is_return", "=", 0]]
              : [
                  ["payment_type", "=", "Receive"],
                  ["party_type", "=", "Customer"],
                ]),
            ...filters,
          ]),
          order_by: first ? "posting_date asc, posting_time asc, creation asc, name asc" : "name asc",
          limit_start: String(result.length),
          limit_page_length: first ? "1" : "500",
        },
        15000,
      );
      if (!Array.isArray(response?.data)) throw Error("ERP documents unavailable");
      if (!response.data.length) return result;
      for (const row of response.data) {
        if (
          !row.name ||
          seen.has(row.name) ||
          !/^\d{4}-\d\d-\d\d$/.test(row.posting_date) ||
          row.posting_date > today
        )
          throw Error("Invalid document");
        seen.add(row.name);
        result.push(row);
      }
      if (first || response.data.length < 500) return result;
    }
    throw Error("Incomplete ERP documents");
  }
  async function sales(filters: Filter[]) {
    return (await list(invoice, salesFields, filters)).map((row) => {
      if (!row.customer) throw Error("Missing customer");
      const sale = {
        ...row,
        grand_total: amount(row.grand_total),
        outstanding_amount: amount(row.outstanding_amount),
      } as Sale;
      money(sale.grand_total, sale.currency);
      money(sale.outstanding_amount, sale.party_account_currency);
      return sale;
    });
  }
  return {
    posted: async () =>
      (
        await list(
          invoice,
          ["customer", "customer_name", "customer_group", "currency", "grand_total"],
          [["posting_date", "=", today]],
        )
      ).map((row) => {
        const total = amount(row.grand_total);
        if (!row.customer || row.posting_date !== today) throw Error("Invalid daily sale");
        money(total, row.currency);
        return {
          name: row.name,
          customer: row.customer,
          customer_name: row.customer_name || row.customer,
          customer_group: row.customer_group,
          currency: row.currency,
          grand_total: total,
        };
      }),
    firstId: async (customer: string) => {
      const [earliest] = await list(invoice, [], [["customer", "=", customer]], true);
      if (!earliest) throw Error("Customer history unavailable");
      return earliest.name;
    },
    recent: () => sales([["posting_date", ">=", shift(today, -1)]]),
    reminderBills: (exactMilestones = false) => list(invoice,
      ["customer", "customer_name", "customer_group", "outstanding_amount", "party_account_currency"],
      [["outstanding_amount", ">", 0], ["posting_date", "<=", shift(today, -15)],
        ...(exactMilestones ? [["posting_date", ">=", shift(today, -45)] as Filter] : [])]),
    open: () => sales([["outstanding_amount", ">", 0]]),
    first: async (sale: Sale) => {
      const [earliest] = await list(invoice, [], [["customer", "=", sale.customer]], true);
      if (!earliest) throw Error("Customer history unavailable");
      return earliest.name === sale.name;
    },
    receipts: async (dayOnly = false) =>
      (await list(payment, paymentFields, [["posting_date", ">=", dayOnly ? today : shift(today, -1)]]))
        .map((row) => {
          if (!row.party || (dayOnly && row.posting_date !== today)) throw Error("Invalid customer receipt");
          const receipt = { ...row, paid_amount: amount(row.paid_amount) } as Receipt;
          money(receipt.paid_amount, receipt.paid_from_account_currency);
          return receipt;
        })
        .filter((row) => row.paid_amount > 0),
  };
}

// The current outstanding_amount on a sales invoice can already reflect today's payments.
// Reconstruct yesterday's open balances from the dated receivables report instead.
export type OpenInvoice = Pick<
  Sale,
  "name" | "customer" | "customer_name" | "posting_date" | "outstanding_amount" | "party_account_currency"
>;
export async function closingInvoices(c: ErpConnection, day: string) {
  const response = await stockRequest(
    c,
    "/api/method/frappe.desk.query_report.run",
    {
      report_name: "Accounts Receivable",
      ignore_prepared_report: "1",
      filters: JSON.stringify({
        company: c.company,
        report_date: day,
        party_type: "Customer",
        ageing_based_on: "Posting Date",
        calculate_ageing_with: "Report Date",
        range: "30,60,90,120",
        in_party_currency: 1,
      }),
    },
    45000,
  );
  const rows = response?.message?.result;
  if (!Array.isArray(rows)) throw Error("No historical receivables");
  const bills = new Map<string, OpenInvoice>();
  for (const r of rows) {
    if (!r.voucher_no && !r.party) continue;
    if (!r.voucher_type) throw Error("Missing voucher type");
    if (r.voucher_type !== "Sales Invoice") continue;
    if (
      !r.voucher_no ||
      !r.party ||
      !/^\d{4}-\d\d-\d\d$/.test(r.posting_date) ||
      r.posting_date > day ||
      !Number.isFinite(Date.parse(r.posting_date))
    )
      throw Error("Invalid outstanding invoice");
    const balance = amount(r.outstanding);
    money(balance, r.currency);
    const old = bills.get(r.voucher_no);
    if (
      old &&
      (old.customer !== r.party ||
        old.party_account_currency !== r.currency ||
        old.posting_date !== r.posting_date)
    )
      throw Error("Inconsistent invoice");
    bills.set(r.voucher_no, {
      name: r.voucher_no,
      customer: r.party,
      customer_name: r.party_name || r.party,
      posting_date: r.posting_date,
      party_account_currency: r.currency,
      outstanding_amount: (old?.outstanding_amount ?? 0) + balance,
    });
  }
  return [...bills.values()].filter((b) => b.outstanding_amount > 0);
}
