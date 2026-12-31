import "server-only";
import { fetchDebts } from "./erpnext-debts";
import { debtReader } from "./manager-debt-read";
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
    const balances = new Map<string, Map<string, number>>();
    const customers = new Set(bills.map(b => b.customer));
    const excluded = new Set<string>();
    if (customers.size) {
      try {
        await fetchDebts(config.id, today, {
          balancesOnly: true,
          skipAging: true,
          reader: debtReader(config, today),
          onLedgerBalance(code, group, currency, balance) {
            if (!customers.has(code)) return;
            if (category(config.id, code, group) !== "customers") {
              excluded.add(code);
              return;
            }
            const unit = currency.trim().toUpperCase();
            if (!/^[A-Z]{3}$/.test(unit)) return;
            const accounts = balances.get(code) ?? new Map<string, number>();
            accounts.set(unit, Math.max(0, balance));
            balances.set(code, accounts);
          },
        });
      } catch {
        balances.clear();
        console.warn("Invoice reminders: customer ledger unavailable");
      }
    }
    return invoiceReminders(branch[1], today, bills.filter(b => !excluded.has(b.customer)), tameerTest, balances);
  });
}
