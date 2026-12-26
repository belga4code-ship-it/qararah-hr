import "server-only";
import { stockRequest } from "./erpnext-stock";
import { fetchDebts } from "./erpnext-debts";
import { fetchBranchCompanyCurrency, type ErpConnection } from "./erpnext-sales";
import {
  amount,
  approvedCustomerGroups,
  performance,
  monthRange,
  type Bill,
  type BranchReport,
  type Payment,
  type TeamLine,
  type RepSettings,
} from "./rep-performance";

type RecordRow = Record<string, unknown>;
type Filter = [string, string, string | number | string[]];
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const invoice = "Sales Invoice";
const payment = "Payment Entry";
const batch = 40;
const headerFields = [
  "name",
  "customer",
  "customer_group",
  "posting_date",
  "is_return",
  "return_against",
  "base_net_total",
  "base_discount_amount",
];
function extractTeam(row: RecordRow): TeamLine {
  return { person: text(row.sales_person), percent: amount(row.allocated_percentage) ?? 0 };
}
function settings(branch: string): RepSettings {
  const all = JSON.parse(process.env.QARARAH_REP_SETTINGS || "{}");
  const config = all[branch] ?? {};
  if (typeof config !== "object" || Array.isArray(config)) throw Error();
  return config;
}
export async function repReport(
  config: ErpConnection,
  month: string,
  today: string,
  signal: AbortSignal,
): Promise<BranchReport> {
  const { from, to, previousFrom, previousTo } = monthRange(month, today);
  const warnings = new Set<string>();
  const currency = await fetchBranchCompanyCurrency(config.id);
  if (!currency) warnings.add("تعذر تثبيت عملة الشركة. يعرض الفرع منفردًا.");
  async function list(doctype: string, fields: string[], filters: Filter[], child?: string, history = false) {
    const rows: RecordRow[] = [];
    const keys = new Set<string>();
    const order = history
      ? "customer asc"
      : child
        ? "`tab" + doctype + "`.name asc, `tab" + child + "`.idx asc"
        : "name asc";
    for (;;) {
      signal.throwIfAborted();
      const { data } = await stockRequest(
        config,
        "/api/resource/" + encodeURIComponent(doctype),
        {
          fields: JSON.stringify(fields),
          filters: JSON.stringify([["company", "=", config.company], ["docstatus", "=", 1], ...filters]),
          order_by: order,
          limit_page_length: "500",
          limit_start: String(rows.length),
          ...(history ? { group_by: "customer" } : {}),
        },
        30000,
      );
      if (!Array.isArray(data)) throw Error("bad page");
      if (!data.length) return rows;
      for (const row of data) {
        const id = text(history ? row.customer : row.name);
        const key = JSON.stringify([id, child ? row.idx : null]);
        if (!id || keys.has(key) || rows.length >= 100000) throw Error("incomplete page");
        keys.add(key);
        rows.push(row);
      }
    }
  }
  async function optional<T>(msg: string, read: () => Promise<T>) {
    try {
      return await read();
    } catch {
      warnings.add(msg);
      return null;
    }
  }
  async function documentTeam(id: string) {
    signal.throwIfAborted();
    const { data } = await stockRequest(
      config,
      "/api/resource/Sales%20Invoice/" + encodeURIComponent(id),
      {},
      15000,
    );
    if (
      data?.name !== id ||
      data.company !== config.company ||
      data.docstatus !== 1 ||
      !Array.isArray(data.sales_team)
    )
      throw Error();
    return data.sales_team.map(extractTeam) as TeamLine[];
  }
  let verified = false;
  async function readBills(filters: Filter[], verify = false) {
    const records = await list(invoice, headerFields, filters);
    if (!records.length) return [];
    const joined = await optional("تعذرت القراءة المجمّعة لفريق المبيعات.", () =>
      list(
        invoice,
        ["name", "sales_team.idx", "sales_team.sales_person", "sales_team.allocated_percentage"],
        filters,
        "Sales Team",
      ),
    );
    const teams = new Map<string, TeamLine[]>();
    for (const row of joined ?? []) {
      if (!Object.hasOwn(row, "sales_person") || !Object.hasOwn(row, "allocated_percentage")) continue;
      const id = text(row.name),
        lines = teams.get(id) ?? [];
      if (row.idx != null || row.sales_person != null || row.allocated_percentage != null)
        lines.push(extractTeam(row));
      teams.set(id, lines);
    }
    if (!teams.size && records.length <= 25) {
      for (const row of records) {
        const id = text(row.name);
        const lines = await optional("تعذرت قراءة مستند الفاتورة.", () => documentTeam(id));
        if (!lines) break;
        teams.set(id, lines);
      }
    }
    if (verify && !teams.size && records.length > 25) {
      const sample = await optional("تعذر فحص مستند الفاتورة.", () => documentTeam(text(records[0].name)));
      if (sample)
        warnings.add(
          sample.length
            ? "وجدنا فريق المبيعات في عينة الفاتورة فقط. تعذرت مطابقة القائمة."
            : "عينة الفاتورة خالية من فريق المبيعات. تعذرت مطابقة القائمة.",
        );
    }
    if (verify && teams.size) {
      const find = (linked: boolean) =>
        records.find(
          (r) =>
            text(r.posting_date) >= from &&
            teams.has(text(r.name)) &&
            Boolean(teams.get(text(r.name))?.length) === linked,
        );
      const sample = find(true) ?? find(false);
      if (sample) {
        const id = text(sample.name);
        const actual = await optional("تعذر فحص العينة من مستند الفاتورة.", () => documentTeam(id));
        if (actual) {
          if (JSON.stringify(actual) !== JSON.stringify(teams.get(id))) throw Error("team mismatch");
          verified = true;
        }
      }
    }
    if (teams.size !== records.length)
      warnings.add("بعض الفواتير لم تُرجع حقول فريق المبيعات. راجع صلاحيات ERPNext.");
    return records.map((row): Bill => {
      const id = text(row.name),
        net = amount(row.base_net_total),
        customer = text(row.customer),
        date = text(row.posting_date);
      if (!customer || !id || net === null || !date || ![0, 1].includes(amount(row.is_return) ?? -1))
        throw Error();
      return {
        id,
        net,
        date,
        customer,
        group: text(row.customer_group),
        returned: !!Number(row.is_return),
        original: text(row.return_against),
        team: teams.get(id) ?? null,
        discount: amount(row.base_discount_amount),
      };
    });
  }
  const dates: Filter = ["posting_date", "between", [from, to]];
  const current = await readBills([dates], true);
  const prior = await optional("تعذرت قراءة الشهر السابق.", () =>
    readBills([["posting_date", "between", [previousFrom, previousTo]]]),
  );
  const bills = [...current, ...(prior ?? [])];
  const payments = await optional("تعذر ربط سندات القبض بالفواتير.", async () => {
    const rows = await list(
      payment,
      [
        "name",
        "source_exchange_rate",
        "references.idx",
        "references.reference_doctype",
        "references.reference_name",
        "references.allocated_amount",
      ],
      [dates, ["payment_type", "=", "Receive"], ["party_type", "=", "Customer"]],
      "Payment Entry Reference",
    );
    if (rows.some(row => !row.reference_doctype || !row.reference_name))
      warnings.add("توجد سندات قبض دون مرجع فاتورة؛ لا تدخل في تحصيل المندوبين.");
    if (rows.some(row => row.reference_doctype && row.reference_doctype !== invoice))
      warnings.add("توجد مخصصات لسندات قبض على مستندات أخرى غير فواتير البيع؛ لا تدخل في تحصيل المندوبين.");
    const payments: Payment[] = [];
    for (const row of rows) {
      if (!Object.hasOwn(row, "reference_doctype")) throw Error();
      if (row.reference_doctype !== invoice) continue;
      const bill = text(row.reference_name),
        value = amount(row.allocated_amount),
        rate = amount(row.source_exchange_rate);
      if (!bill || value === null || rate === null || rate <= 0) throw Error();
      payments.push({ bill, value: value * rate });
    }
    return payments;
  });
  const known = new Set(bills.map((b) => b.id));
  const needed = [
    ...new Set(
      [...bills.map((b) => (b.returned ? b.original : "")), ...(payments ?? []).map((p) => p.bill)].filter(
        (id) => id && !known.has(id),
      ),
    ),
  ];
  const references: Bill[] = [];
  for (let i = 0; i < needed.length; i += batch) {
    const extra = await optional("تعذر جلب بعض الفواتير الأصلية.", () =>
      readBills([["name", "in", needed.slice(i, i + batch)]]),
    );
    if (!extra) break;
    references.push(...extra);
  }
  const existing = await optional("تعذر التحقق من أول شراء للعملاء.", async () => {
    const ids = [...new Set(current.filter((b) => !b.returned).map((b) => b.customer))];
    const seen = new Set<string>();
    for (let i = 0; i < ids.length; i += batch) {
      const customers = await list(
        invoice,
        ["customer"],
        [
          ["customer", "in", ids.slice(i, i + batch)],
          ["posting_date", "<", from],
          ["is_return", "=", 0],
        ],
        undefined,
        true,
      );
      for (const row of customers) seen.add(text(row.customer));
    }
    return seen;
  });
  const profits = await optional("تعذر جلب إجمالي الربح للفواتير.", async () => {
    const { message } = await stockRequest(
      config,
      "/api/method/frappe.desk.query_report.run",
      {
        report_name: "Gross Profit",
        ignore_prepared_report: "1",
        filters: JSON.stringify({
          company: config.company,
          group_by: "Invoice",
          from_date: from,
          to_date: to,
          include_returned_invoices: 1,
        }),
      },
      90000,
    );
    if (!Array.isArray(message?.result)) throw Error();
    const index = new Map(current.map((b) => [b.id, b]));
    const map = new Map<string, number>();
    for (const row of message.result) {
      if (!row || row.parent_invoice || Number(row.indent) > 0) continue;
      const id = text(row.sales_invoice || row.invoice_or_item),
        profit = amount(row.gross_profit),
        sold = amount(row.selling_amount);
      const bill = index.get(id);
      if (
        !bill ||
        profit === null ||
        sold === null ||
        Math.abs(sold - bill.net) > 0.02 ||
        (currency && row.currency && row.currency !== currency)
      )
        continue;
      if (map.has(id)) throw Error();
      map.set(id, profit);
    }
    if (map.size < current.length) warnings.add("ربح بعض الفواتير غير مطابق أو غير متاح.");
    return map;
  });
  const groups = approvedCustomerGroups(config.id);
  const debts = await optional("تعذر جلب تحليل المدينين؛ المديونية غير متاحة.", async () => {
    if (!currency) throw Error("missing currency");
    const report = await fetchDebts(config.id, to, { balancesOnly: true, withCustomerGroups: true, skipAging: true });
    if (report.rows.some(row => row.currency.toUpperCase() !== currency)) {
      warnings.add("توجد مديونيات بعملات مختلفة أو غير محددة؛ لم تُجمع مديونية المندوبين.");
      return null;
    }
    const result = new Map<string, number>(Object.values(groups).map(person => [person, 0]));
    let unassigned = false;
    for (const row of report.rows) {
      const person = Object.hasOwn(groups, row.group) ? groups[row.group] : null;
      if (!person) { unassigned = true; continue; }
      result.set(person, (result.get(person) ?? 0) + row.balance);
    }
    if (unassigned) warnings.add("توجد مديونيات في مجموعات غير معتمدة لمندوب؛ لم تُنسب لأي مندوب.");
    return result;
  });
  const configData = await optional("راجع إعدادات الربط والمستهدفات.", async () => settings(config.id));
  const result = performance({
    month,
    bills,
    references,
    payments,
    debts,
    existing,
    profits,
    settings: { ...configData, groups: approvedCustomerGroups(config.id) },
  });
  if (!prior) for (const r of result.reps) r.growth = null;
  return {
    ...result,
    priorAvailable: !!prior,
    paymentsAvailable: payments !== null,
    verified,
    currency,
    warnings: [...warnings],
  };
}
