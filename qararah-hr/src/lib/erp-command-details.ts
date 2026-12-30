import "server-only";
import { stockRequest } from "./erpnext-stock";
import type { ErpConnection } from "./erpnext-sales";
import { financialReport } from "./erp-financial";
import { fetchDebts } from "./erpnext-debts";
import { splitDebts } from "./command-debt";
import { amount, days, previous, latestReceipt, type Range } from "./sales-command";
import { approvedCustomerGroups, allocation, type Bill, type TeamLine } from "./rep-performance";
import { debtTrend, salesRows, type Line, type View, type DetailKind, type DetailResult } from "./command-details";

type RecordRow = Record<string, unknown>;
type Filter = [string, string, string | number | string[]];
const text = (s: unknown) => (typeof s === "string" ? s : "");
const invoice = "Sales Invoice",
  payment = "Payment Entry";
const received: Filter[] = [
  ["party_type", "=", "Customer"],
  ["payment_type", "=", "Receive"],
];
const period = (r: Range): Filter => ["posting_date", "between", [r.from, r.to]];
const customerFields = [
  "customer",
  "customer_group",
  "posting_date",
  "is_return",
  "return_against",
  "base_net_total",
];
export async function loadDetail(
  config: ErpConnection,
  kind: DetailKind,
  view: View,
  range: Range,
  currency: string,
  signal: AbortSignal,
  documentId: string,
  customerCode: string | null = null,
  reader?: import("./manager-debt-read").DebtReader,
): Promise<DetailResult> {
  if (reader && (kind !== "debts" || view !== "branches" || documentId || customerCode || currency !== "LYD" || range.from !== range.to.slice(0,4)+"-01-01")) throw Error("Restricted debt scope");
  const warnings: string[] = [];
  const result = (rows: Line[], total = rows.reduce((sum, r) => sum + r.value, 0)) => ({
    currency,
    rows,
    total,
    warnings,
  });
  const groups = approvedCustomerGroups(config.id);
  const person = (group: string) => (Object.hasOwn(groups, group) ? groups[group] : "غير مرتبط");
  async function list(
    doctype: string,
    fields: string[],
    filters: Filter[],
    child = "",
    latest?: Set<string>,
    visit?: (row: RecordRow) => void,
  ) {
    const isPayment = doctype === payment;
    const party = isPayment ? "party" : "customer";
    const order = latest
      ? "posting_date desc, " + (isPayment ? "" : "posting_time desc, ") + "creation desc, name desc"
      : child
        ? "`tabSales Invoice`.name asc, `tab" + child + "`.idx asc"
        : "name asc";
    const keys = new Set<string>();
    const rows: RecordRow[] = [];
    const base: Filter[] =
      doctype === "Customer"
        ? []
        : [
            ["company", "=", config.company],
            ["docstatus", "=", 1],
          ];
    for (;;) {
      signal.throwIfAborted();
      const { data } = await stockRequest(
        config,
        "/api/resource/" + encodeURIComponent(doctype),
        {
          fields: JSON.stringify(["name", ...fields]),
          filters: JSON.stringify([...base, ...filters]),
          order_by: order,
          limit_start: String(keys.size),
          limit_page_length: "500",
        },
        30000, reader,
      );
      if (!Array.isArray(data)) throw Error();
      if (!data.length) return rows;
      for (const row of data) {
        const key = JSON.stringify([row.name, child ? row.idx : null]);
        if ((latest && !row[party]) || !row.name || keys.has(key) || keys.size >= 100000) throw Error();
        keys.add(key);
        if (visit) {
          const date = text(row.posting_date);
          if (!date || date > range.to) throw Error();
          if (date >= range.from) visit(row);
        }
        if (!latest || latest.delete(row[party])) rows.push(row);
      }
      if (latest && !latest.size && (!visit || data.at(-1).posting_date < range.from)) return rows;
    }
  }
  async function optional<T>(message: string, read: () => Promise<T>) {
    try {
      return await read();
    } catch {
      signal.throwIfAborted();
      warnings.push(message);
      return null;
    }
  }
  if (documentId) {
    const { data: d } = await stockRequest(
      config,
      "/api/resource/Sales%20Invoice/" + encodeURIComponent(documentId),
      {},
      30000,
    );
    if (
      d?.name !== documentId ||
      d.company !== config.company ||
      d.docstatus !== 1 ||
      Number(d.is_return) !== 0 ||
      !d.posting_date ||
      d.posting_date < range.from ||
      d.posting_date > range.to ||
      !Array.isArray(d.items)
    )
      throw Error();
    return result(
      d.items.map((item: RecordRow) => ({
        value: amount(item.base_net_amount),
        cells: [
          text(item.item_name) || text(item.item_code),
          text(item.uom),
          amount(item.qty),
          amount(item.base_net_rate),
          amount(item.base_net_amount),
        ],
      })),
    );
  }
  if (kind === "profit") {
    const { result: report, summary } = await financialReport(config.id, config.company, range.from, range.to);
    const net = summary.find((r) => /net\s+(profit|loss)|صافي\s+(الربح|الأرباح|الخسار)/i.test(r.label));
    if (!net || (net.currency && net.currency !== currency)) throw Error();
    const rows: Line[] = [];
    for (const r of report.result) {
      const label = text(r?.account_name) || text(r?.account);
      if (label && r.total != null) rows.push({ cells: [label, amount(r.total)], value: 0 });
    }
    if (!rows.length) warnings.push("لا تتوفر تفاصيل بنود قائمة الأرباح والخسائر.");
    return result(rows, /net loss|صافي الخسار/i.test(net.label) ? -Math.abs(net.value) : net.value);
  }
  if (kind === "payments" && customerCode) {
    // Match the debtor card's latest receipt: account currency and amount paid by the customer.
    const entries = await list(
      payment,
      ["party", "posting_date", "paid_amount", "paid_from_account_currency"],
      [...received, ["party", "=", customerCode], ["paid_from_account_currency", "=", currency], period(range)],
    );
    const months = new Map<string, { count: number; value: number }>();
    for (const date of days(range)) months.set(date.slice(0, 7), { count: 0, value: 0 });
    for (const entry of entries) {
      const date = text(entry.posting_date);
      const month = months.get(date.slice(0, 7));
      if (
        !month ||
        date < range.from ||
        date > range.to ||
        entry.party !== customerCode ||
        entry.paid_from_account_currency !== currency
      )
        throw Error();
      month.count++;
      month.value += amount(entry.paid_amount);
    }
    return result(
      Array.from(months, ([month, { count, value }]) => ({
        cells: [month, count, value],
        value,
      })).reverse(),
    );
  }
  if (kind === "payments") {
    const entries = await list(
      payment,
      ["party", "party_name", "posting_date", "mode_of_payment", "base_received_amount"],
      received.concat([period(range)]),
    );
    const customers = await optional("تعذرت قراءة مجموعات العملاء.", () =>
      list("Customer", ["customer_group"], []),
    );
    const directory = new Map(customers?.map((r) => [r.name, text(r.customer_group)]));
    return result(
      entries.map((r) => {
        const group = directory.get(r.party) || "غير محدد",
          rep = person(group),
          value = amount(r.base_received_amount);
        return {
          value,
          group,
          rep,
          cells: [
            text(r.name),
            text(r.posting_date),
            text(r.party_name) || text(r.party),
            rep,
            text(r.mode_of_payment) || null,
            value,
          ],
        };
      }),
    );
  }
  if (kind === "debts") {
    async function movement() {
      signal.throwIfAborted();
      const body = await stockRequest(
        config,
        "/api/method/frappe.desk.query_report.run",
        {
          report_name: "Garrara Customer Ledger Summary",
          ignore_prepared_report: "1",
          filters: JSON.stringify({ company: config.company, from_date: range.from, to_date: range.to }),
        },
        60000,
      );
      const data = body.message?.result;
      if (!Array.isArray(data)) throw Error();
      const byCode = new Map<string, RecordRow>();
      for (const row of data) {
        if (
          !row.party ||
          (customerCode && row.party !== customerCode) ||
          text(row.account_currency || row.currency).toUpperCase() !== currency
        )
          continue;
        if (byCode.has(row.party)) throw Error();
        byCode.set(row.party, row);
      }
      return byCode;
    }
    const field = (row: RecordRow, key: string) => amount(row[key + "_in_account_currency"] ?? row[key]);
    if (customerCode) {
      const row = (await movement()).get(customerCode);
      if (!row) throw Error();
      const opening = field(row, "opening_balance"),
        closing = field(row, "closing_balance"),
        invoices = field(row, "invoiced_amount"),
        paid = field(row, "paid_amount"),
        returns = field(row, "return_amount");
      const entries = await list(
        payment,
        ["party", "posting_date", "paid_amount", "paid_from_account_currency"],
        [...received, ["party", "=", customerCode], ["paid_from_account_currency", "=", currency], period(range)],
      );
      const cash = entries.reduce((sum, r) => {
        if (r.party !== customerCode || text(r.posting_date) < range.from) throw Error();
        return sum + latestReceipt([r], currency, range.to).lastAmount!;
      }, 0);
      const other = closing - opening - invoices + paid + returns;
      return result([
        {
          cells: [range.from.slice(0, 7), opening, invoices, cash, paid, returns, other, closing],
          value: closing,
        },
      ]);
    }
    const ledger = await fetchDebts(config.id, range.to, {
      balancesOnly: true,
      skipAging: true,
      classificationGroups: "all", reader,
    });
    const debits = ledger.rows.filter((r) => r.currency.toUpperCase() === currency);
    if (debits.length !== ledger.rows.length) warnings.push("استُبعدت أرصدة بعملات أخرى.");
    const { customers } = splitDebts(config.id, debits, []);
    if (!customers.length) {
      if (
        ledger.rows.length &&
        !debits.length &&
        !ledger.customerCredits.some((r) => r.currency.toUpperCase() === currency)
      )
        throw Error();
      return result([]);
    }
    const fullYear = range.from.endsWith("-01-01");
    const periodRows = fullYear ? null : await optional("تعذرت قراءة مشتريات الفترة.", movement);
    const receipts = new Map<string, number>(),
      counts = new Map<string, number>();
    const until: Filter = ["posting_date", "<=", range.to];
    const codes = () => new Set(customers.map((r) => r.customerCode));
    const [paid, bought] = await Promise.all([
      optional("تعذرت قراءة آخر سندات القبض.", async () => {
        const data = await list(
          payment,
          ["party", "posting_date", "paid_amount", "paid_from_account_currency"],
          [...received, until, ["paid_from_account_currency", "=", currency]],
          "",
          codes(),
          (row) => {
            const code = text(row.party);
            receipts.set(code, (receipts.get(code) ?? 0) + latestReceipt([row], currency, range.to).lastAmount!);
          },
        );
        return new Map(data.map((r) => [r.party, latestReceipt([r], currency, range.to)]));
      }),
      optional("تعذرت قراءة آخر عمليات الشراء.", async () => {
        const data = await list(
          invoice,
          ["customer", "posting_date", "base_grand_total"],
          [until, ["is_return", "=", 0]],
          "",
          codes(),
          (row) => {
            const code = text(row.customer);
            counts.set(code, (counts.get(code) ?? 0) + 1);
          },
        );
        return new Map(
          data.map((r) => [r.customer, { date: text(r.posting_date), value: amount(r.base_grand_total) }]),
        );
      }),
    ]);
    const rows = customers.map((r) => {
      const code = r.customerCode,
        opening = r.yearOpening == null ? null : Math.max(0, r.yearOpening);
      const periodRow = periodRows?.get(code);
      const purchases = fullYear
        ? (r.yearPurchases ?? null)
        : periodRow
          ? field(periodRow, "invoiced_amount")
          : null;
      const cash = paid ? (receipts.get(code) ?? 0) : null;
      const trend = debtTrend(r.balance, opening, bought ? (counts.get(code) ?? 0) : null, cash);
      const receipt = paid?.get(r.customerCode),
        buy = bought?.get(r.customerCode),
        rep = person(r.group);
      return {
        value: r.balance,
        debt: { code, opening, purchases, receipts: cash, trend },
        group: r.group,
        rep,
        days: paid ? (receipt?.daysSincePayment ?? null) : undefined,
        cells: [
          r.name,
          r.group,
          opening,
          purchases,
          cash,
          r.balance,
          trend,
          receipt?.lastPayment ?? null,
          receipt?.lastAmount ?? null,
          receipt?.daysSincePayment ?? null,
          buy?.date ?? null,
          buy?.value ?? null,
        ],
      };
    });
    if (rows.some((r) => r.debt.opening == null || r.debt.purchases == null))
      warnings.push("بعض أرصدة البداية أو المشتريات غير متاحة. لا تُحسب القيم الناقصة كصفر.");
    return result(rows);
  }
  if (kind === "invoices") {
    const entries = await list(
      invoice,
      ["customer", "customer_name", "customer_group", "posting_date", "base_net_total", "base_grand_total"],
      [period(range), ["is_return", "=", 0]],
    );
    return result(
      entries.map((r) => ({
        value: 1,
        group: text(r.customer_group),
        invoice: text(r.name),
        cells: [
          text(r.name),
          text(r.posting_date),
          text(r.customer_name) || text(r.customer),
          text(r.customer_group),
          amount(r.base_net_total),
          amount(r.base_grand_total),
        ],
      })),
    );
  }
  async function sales(periodRange: Range) {
    const filters = [period(periodRange)];
    const entries = await list(invoice, [...customerFields, "customer_name"], filters);
    if (entries.some((r) => !text(r.customer) || ![0, 1].includes(amount(r.is_return)))) throw Error();
    const facts: { id: string; name: string; net: number; returned: boolean }[] = [];
    const append = (id: string, name: string, net: number, returned: boolean) =>
      facts.push({ id, name, net, returned });
    const index = new Map(entries.map((r) => [r.name, r]));
    if (view === "items") {
      const lines = await list(
        invoice,
        ["items.idx", "items.item_code", "items.item_name", "items.base_net_amount"],
        filters,
        "Sales Invoice Item",
      );
      const sums = new Map<unknown, number>();
      for (const r of lines) {
        const bill = index.get(r.name),
          code = text(r.item_code) || text(r.item_name),
          net = amount(r.base_net_amount);
        if (!bill || !code) throw Error();
        append(code, text(r.item_name) || code, net, !!amount(bill.is_return));
        sums.set(r.name, (sums.get(r.name) ?? 0) + net);
      }
      for (const r of entries)
        if (!sums.has(r.name) || Math.abs(sums.get(r.name)! - amount(r.base_net_total)) > 0.02) throw Error();
    } else if (view === "reps") {
      const lookup = new Map<string, Bill>();
      async function teams(records: RecordRow[], where: Filter[]) {
        const members = await list(
          invoice,
          ["sales_team.idx", "sales_team.sales_person", "sales_team.allocated_percentage"],
          where,
          "Sales Team",
        );
        const byId = new Map<string, TeamLine[]>();
        for (const r of members) {
          if (!Object.hasOwn(r, "sales_person") || !Object.hasOwn(r, "allocated_percentage")) throw Error();
          const id = text(r.name),
            lines = byId.get(id) ?? [];
          if (r.idx != null || r.sales_person != null)
            lines.push({ person: text(r.sales_person), percent: Number(r.allocated_percentage) });
          byId.set(id, lines);
        }
        for (const r of records) {
          const id = text(r.name);
          lookup.set(id, {
            id,
            team: byId.get(id) ?? null,
            net: amount(r.base_net_total),
            returned: !!amount(r.is_return),
            date: text(r.posting_date),
            original: text(r.return_against),
            customer: text(r.customer),
            group: text(r.customer_group),
            discount: null,
          });
        }
      }
      await teams(entries, filters);
      const originals = [
        ...new Set(
          [...lookup.values()]
            .filter((b) => b.returned && !b.team?.length && b.original && !lookup.has(b.original))
            .map((b) => b.original),
        ),
      ];
      for (let i = 0; i < originals.length; i += 40) {
        const where: Filter[] = [["name", "in", originals.slice(i, i + 40)]];
        await teams(await list(invoice, customerFields, where), where);
      }
      for (const r of entries) {
        const bill = lookup.get(text(r.name))!,
          link = allocation(bill, lookup, { groups });
        if (!link) append("", "غير منسوب", bill.net, bill.returned);
        else
          for (const line of link.lines)
            append(line.person, line.person, (bill.net * line.percent) / 100, bill.returned);
      }
    } else
      for (const r of entries) {
        const byBranch = view === "branches";
        append(
          byBranch ? config.id : text(r.customer),
          byBranch ? config.name : text(r.customer_name) || text(r.customer),
          amount(r.base_net_total),
          !!amount(r.is_return),
        );
      }
    return facts;
  }
  const current = await sales(range),
    prior = await optional("تعذرت المقارنة مع الفترة السابقة.", () => sales(previous(range)));
  const table = salesRows();
  for (const r of current) table.add(r.id, r.name, r.net, r.returned, false);
  for (const r of prior ?? []) table.add(r.id, r.name, r.net, r.returned, true);
  return result(table.lines(!!prior));
}
