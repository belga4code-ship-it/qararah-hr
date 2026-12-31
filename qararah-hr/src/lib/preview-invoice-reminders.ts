import "server-only";
import { category } from "./command-debt";
import { customerLabel } from "./whatsapp-top-debts";
import { branchConnections } from "./erpnext-sales";
import { tripoliDate } from "./qararah-exchange";
import { customerSource } from "./whatsapp-customer-source";
import { invoiceReminders, type OpenBill, reminderBranches } from "./invoice-reminders";
import { serializeReport } from "./whatsapp-report-queue";

export async function previewInvoices(id: unknown, tameerTest = false) {
  const branch = reminderBranches.find(([key]) => key === id);
  if (!branch || (tameerTest && id !== "tameer")) return null;
  return serializeReport(async () => {
    const today = tripoliDate();
    const config = (await branchConnections()).find((c) => c.id === id);
    if (!config?.key || !config.secret || !config.company) throw Error("Missing credentials");
    const rows = await customerSource(config, today).reminderBills(tameerTest);
    const bills: OpenBill[] = [];
    for (const r of rows) {
      if (!r.customer || !r.customer_group) throw Error("Unclassified customer");
      if (category(config.id, r.customer, r.customer_group) !== "customers") continue;
      bills.push({
        name: r.name,
        customer: r.customer,
        customer_name: customerLabel(r.customer_name || r.customer, bills.length),
        customer_group: r.customer_group,
        posting_date: r.posting_date,
        outstanding_amount: r.outstanding_amount,
        party_account_currency: r.party_account_currency,
      });
    }
    return invoiceReminders(branch[1], today, bills, tameerTest);
  });
}
