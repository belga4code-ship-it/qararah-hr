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
    recent: () => sales([["posting_date", ">=", shift(today, -1)]]),
    open: () => sales([["outstanding_amount", ">", 0]]),
    first: async (sale: Sale) => {
      const [earliest] = await list(invoice, [], [["customer", "=", sale.customer]], true);
      if (!earliest) throw Error("Customer history unavailable");
      return earliest.name === sale.name;
    },
    receipts: async () =>
      (await list(payment, paymentFields, [["posting_date", ">=", shift(today, -1)]]))
        .map((row) => {
          if (!row.party) throw Error("Missing customer");
          const receipt = { ...row, paid_amount: amount(row.paid_amount) } as Receipt;
          money(receipt.paid_amount, receipt.paid_from_account_currency);
          return receipt;
        })
        .filter((row) => row.paid_amount > 0),
  };
}
