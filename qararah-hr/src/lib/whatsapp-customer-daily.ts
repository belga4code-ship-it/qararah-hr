import "server-only";
import type { ErpConnection } from "./erpnext-sales";
import type { ReportExport, ReportCell } from "./whatsapp-report-export";
import { closingInvoices, customerSource } from "./whatsapp-customer-source";
import { ageBand, daysOpen, money } from "./whatsapp-customer-events";
import { shift } from "./sales-command";
import { approvedCustomerGroups } from "./rep-performance";

const local = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tripoli",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});
export function dailyReportDate(now: Date) {
  const f = Object.fromEntries(local.formatToParts(now).map((p) => [p.type, p.value]));
  return f.hour === "09" ? shift([f.year, f.month, f.day].join("-"), -1) : null;
}
async function readBranch(c: ErpConnection, date: string) {
  const api = customerSource(c, date);
  const [sales, receipts, open] = await Promise.all([
    api.posted().catch(() => null),
    api.receipts(true).catch(() => null),
    closingInvoices(c, date).catch(() => null),
  ]);
  const first = new Set<string>();
  const queue = new Set(sales?.map((s) => s.customer)).values();
  const until = Date.now() + 60000;
  let historyFailed = false;
  async function loadHistory() {
    for (const customer of queue) {
      if (Date.now() > until) {
        historyFailed = true;
        return;
      }
      try {
        first.add(await api.firstId(customer));
      } catch {
        historyFailed = true;
      }
    }
  }
  await Promise.all([loadHistory(), loadHistory()]);
  return { sales, receipts, open, first, historyFailed };
}
type Rows = ReportCell[][];
function add(map: Map<string, number>, unit: string, n: number) {
  map.set(unit, (map.get(unit) ?? 0) + n);
}
const totals = (m: Map<string, number>) => [...m].map(([unit, n]) => money(n, unit)).join(" | ") || "0";
const bands = ["30–59", "60–89", "90", "فوق 90"];
export async function customerDailyReport(configs: ErpConnection[], scope: Set<string>, date: string) {
  const queue = configs.filter((c) => scope.has(c.id) && c.company && c.key && c.secret).values();
  const data = new Map<string, Awaited<ReturnType<typeof readBranch>>>();
  async function worker() {
    for (const c of queue) data.set(c.id, await readBranch(c, date));
  }
  await Promise.all([worker(), worker()]);
  const overview: Rows = [],
    purchases: Rows = [],
    otherSales: Rows = [],
    payments: Rows = [],
    milestones: Rows = [],
    risk: Rows = [],
    balances: Rows = [];
  const salesTotals = new Map<string, number>(),
    paidTotals = new Map<string, number>();
  const ages = bands.map(() => new Map<string, number>());
  const followUp: {
    customer: string;
    branch: string;
    count: number;
    oldest: number;
    amounts: Map<string, number>;
  }[] = [];
  const missing: string[] = [];
  let available = 0,
    customers = 0,
    newCount = 0,
    payers = 0,
    invoiceCount = 0,
    saleBranches = 0,
    paidBranches = 0,
    debtBranches = 0;
  for (const id of scope) {
    const name = configs.find((c) => c.id === id)?.name || id;
    const branch = data.get(id);
    if (!branch) {
      missing.push(name + " (الاتصال)");
      continue;
    }
    const { sales, receipts, open, first, historyFailed } = branch;
    const failures = [
      !sales && "البيع",
      !receipts && "القبض",
      !open && "الأرصدة",
      historyFailed && "أول شراء",
    ].filter(Boolean);
    if (failures.length) missing.push(name + " (" + failures.join("، ") + ")");
    if (!sales && !receipts && !open) continue;
    available++;
    const localPaid = new Map<string, number>(),
      localSales = new Map<string, number>();
    const byCustomer = new Map<string, (typeof followUp)[number]>();
    const older = new Set<string>();
    const remaining = new Map<string, Map<string, number>>();
    const billBalances = new Map<string, string>();
    if (open) debtBranches++;
    for (const b of open ?? []) {
      const days = daysOpen(b, date);
      const currency = b.party_account_currency;
      const balance = money(b.outstanding_amount, currency);
      billBalances.set(b.name, balance);
      const unitMap = remaining.get(b.customer) ?? new Map<string, number>();
      add(unitMap, currency, b.outstanding_amount);
      remaining.set(b.customer, unitMap);
      if (!ageBand(days)) continue;
      older.add(b.customer);
      if (days > 30 && b.outstanding_amount > 0) {
        const row = byCustomer.get(b.customer) ?? {
          customer: b.customer_name || b.customer,
          branch: name,
          count: 0,
          oldest: days,
          amounts: new Map<string, number>(),
        };
        row.count++;
        row.oldest = Math.max(row.oldest, days);
        add(row.amounts, currency, b.outstanding_amount);
        byCustomer.set(b.customer, row);
      }
      const bucket = days > 90 ? 3 : days === 90 ? 2 : days >= 60 ? 1 : 0;
      add(ages[bucket], currency, b.outstanding_amount);
      balances.push([b.customer_name, name, b.name, b.posting_date, days, balance]);
      if ([30, 60, 90, 91].includes(days))
        milestones.push([
          b.customer_name,
          name,
          b.name,
          b.posting_date,
          days === 91 ? "فوق 90" : days,
          balance,
        ]);
    }
    followUp.push(...byCustomer.values());
    const reps = approvedCustomerGroups(id);
    const buyers = new Set<string>(),
      paidBy = new Set<string>();
    let fresh = 0;
    if (sales) saleBranches++;
    for (const s of sales ?? []) {
      buyers.add(s.customer);
      invoiceCount++;
      add(localSales, s.currency, s.grand_total);
      add(salesTotals, s.currency, s.grand_total);
      if (first.has(s.name)) fresh++;
      const row = [
        s.customer_name,
        name,
        s.name,
        money(s.grand_total, s.currency),
        open ? (billBalances.get(s.name) ?? "0") : null,
        Object.hasOwn(reps, s.customer_group) ? reps[s.customer_group] : null,
      ];
      if (first.has(s.name)) purchases.push(row);
      else otherSales.push(row);
      if (older.has(s.customer)) risk.push(row);
    }
    if (receipts) paidBranches++;
    for (const r of receipts ?? []) {
      paidBy.add(r.party);
      add(localPaid, r.paid_from_account_currency, r.paid_amount);
      add(paidTotals, r.paid_from_account_currency, r.paid_amount);
      payments.push([
        r.party_name || r.party,
        name,
        r.name,
        money(r.paid_amount, r.paid_from_account_currency),
        open ? totals(remaining.get(r.party) ?? new Map()) : null,
      ]);
    }
    customers += buyers.size;
    newCount += fresh;
    payers += paidBy.size;
    overview.push([
      name,
      sales ? buyers.size : null,
      sales && !historyFailed ? fresh : null,
      sales ? totals(localSales) : null,
      receipts ? totals(localPaid) : null,
      open ? older.size : null,
    ]);
  }
  if (!available) throw Error("No customer data");
  followUp.sort((a, b) => b.oldest - a.oldest || a.customer.localeCompare(b.customer, "ar"));
  const summary = [
    "الفروع المتاحة " + available + " من " + scope.size + (missing.length ? " · بيانات جزئية" : ""),
    ...(missing.length ? ["غير متاح · " + missing.join("، ")] : []),
    ...(saleBranches
      ? [
          "البيع قبل المرتجعات · " + totals(salesTotals),
          "المشترون " + customers + " · أول شراء مؤكد " + newCount + " · الفواتير " + invoiceCount,
        ]
      : []),
    ...(paidBranches
      ? [
          "التحصيل · " + totals(paidTotals),
          "العملاء اللي دفعوا " + payers + " · سندات القبض " + payments.length,
        ]
      : []),
    ...(debtBranches
      ? [
          "عملاء بفواتير تجاوزت 30 يوم · " + followUp.length,
          "أرصدة الفواتير المفتوحة حسب العمر",
          ...bands.map((b, i) => b + " يوم · " + totals(ages[i])),
          "فواتير بلغت حد المتابعة · " + milestones.length,
        ]
      : []),
    ...(debtBranches && saleBranches
      ? ["فواتير بيع لعملاء عليهم دين من 30 يوم أو أكثر · " + risk.length]
      : []),
    "العميل ينحسب مرة لكل فرع. العمر من تاريخ الفاتورة.",
  ];
  const message = summary.map((line) => {
    if (line.startsWith("غير متاح")) return "⚠️ " + line;
    if (line.startsWith("البيع قبل")) return "\n🛒 *" + line + "*";
    if (line.startsWith("التحصيل")) return "\n💰 *" + line + "*";
    if (line.startsWith("عملاء بفواتير"))
      return [
        "\n📌 *" + line + "*",
        ...(followUp.length
          ? [
              "أقدم الحالات حسب عمر الفاتورة",
              ...followUp
                .slice(0, 3)
                .map(
                  (r) =>
                    "• " + r.customer.replace(/[\r\n]+/g, " ") + " · " + r.branch + " · " + r.oldest + " يوم",
                ),
              "كل الأسماء والأرصدة في ملف PDF المرفق.",
            ]
          : []),
      ].join("\n");
    if (line.startsWith("أرصدة")) return "\n📊 *" + line + "*";
    if (line.startsWith("فواتير بلغت")) return "\n" + line;
    return line;
  });
  const sections: NonNullable<ReportExport["sections"]> = [];
  function section(title: string, columns: string[], rows: Rows) {
    for (let i = 0; i < rows.length; i += 180)
      sections.push({ title: title + (i ? " · تابع" : ""), columns, rows: rows.slice(i, i + 180) });
  }
  section(
    "عملاء بفواتير تجاوزت 30 يوم",
    ["اسم العميل", "الفرع", "الفواتير", "أقدمها بالأيام", "رصيدها المفتوح"],
    followUp.map((r) => [r.customer, r.branch, r.count, r.oldest, totals(r.amounts)]),
  );
  const saleHeaders = ["العميل", "الفرع", "الفاتورة", "الإجمالي", "المتبقي منها", "المندوب"];
  section("أول شراء في الفرع", saleHeaders, purchases);
  section("باقي فواتير البيع", saleHeaders, otherSales);
  section("سندات قبض العملاء", ["العميل", "الفرع", "السند", "المقبوض", "فواتير مفتوحة آخر اليوم"], payments);
  section(
    "بلغت حد المتابعة",
    ["العميل", "الفرع", "الفاتورة", "تاريخ البيع", "الأيام", "المتبقي"],
    milestones,
  );
  section("شراء مع مديونية سابقة", saleHeaders, risk);
  section(
    "فواتير مفتوحة من 30 يوم",
    ["العميل", "الفرع", "الفاتورة", "تاريخ البيع", "الأيام", "المتبقي"],
    balances,
  );
  const report: ReportExport = {
    title: "حركة العملاء والتحصيل",
    key: "daily_customer_activity",
    branchId: "holding",
    branch: "الفروع المصرّح بها",
    source: "ERPNext",
    period: date,
    updatedAt: date,
    formats: ["pdf"],
    summary,
    columns: ["الفرع", "المشترون", "جدد", "فواتير البيع", "القبض", "عملاء 30 يوم وأكثر"],
    rows: overview,
    sections,
  };
  return { report, message };
}
