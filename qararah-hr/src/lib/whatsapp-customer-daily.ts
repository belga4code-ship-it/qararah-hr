import "server-only";
import type { ErpConnection } from "./erpnext-sales";
import type { ReportExport, ReportCell } from "./whatsapp-report-export";
import { closingInvoices, customerSource } from "./whatsapp-customer-source";
import { daysOpen, money } from "./whatsapp-customer-events";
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
const thresholds = [30, 60, 90, 91];
// Retain only changes at close and the context needed for yesterday's buyers.
function dailyBalances(open: Awaited<ReturnType<typeof closingInvoices>>, buyers: Set<string>, date: string) {
  const previous = new Set<string>();
  const remaining = new Map<string, string>();
  const due = [];
  for (const b of open) {
    if (!(b.outstanding_amount > 0)) continue;
    const days = daysOpen(b, date);
    if (buyers.has(b.customer)) {
      if (days > 0) previous.add(b.customer);
      if (days === 0) remaining.set(b.name, money(b.outstanding_amount, b.party_account_currency));
    }
    if (thresholds.includes(days)) due.push({ bill: b, days });
  }
  return { previous, remaining, due };
}

async function readBranch(c: ErpConnection, date: string) {
  const api = customerSource(c, date);
  const [sales, receipts, invoices] = await Promise.all([
    api.posted().catch(() => null),
    api.receipts(true).catch(() => null),
    closingInvoices(c, date).catch(() => null),
  ]);
  const first = new Set<string>();
  const buyers = new Set(sales?.map((s) => s.customer));
  const open = invoices ? dailyBalances(invoices, buyers, date) : null;
  const queue = buyers.values();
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
    risk: Rows = [];
  const milestones = thresholds.map((days) => ({
    days,
    rows: [] as Rows,
    amounts: new Map<string, number>(),
  }));
  const salesTotals = new Map<string, number>(),
    paidTotals = new Map<string, number>();
  const missing: string[] = [];
  let available = 0,
    customers = 0,
    newCount = 0,
    payers = 0,
    invoiceCount = 0,
    saleBranches = 0,
    paidBranches = 0,
    riskBranches = 0,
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
    if (open) {
      debtBranches++;
      if (sales) riskBranches++;
      for (const { bill, days } of open.due) {
        const group = milestones[thresholds.indexOf(days)];
        add(group.amounts, bill.party_account_currency, bill.outstanding_amount);
        group.rows.push([
          bill.customer_name || bill.customer,
          name,
          bill.name,
          bill.posting_date,
          days,
          money(bill.outstanding_amount, bill.party_account_currency),
        ]);
      }
    }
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
        open ? (open.remaining.get(s.name) ?? "0") : null,
        Object.hasOwn(reps, s.customer_group) ? reps[s.customer_group] : null,
      ];
      if (first.has(s.name)) purchases.push(row);
      if (open?.previous.has(s.customer)) risk.push(row);
      else if (!first.has(s.name)) otherSales.push(row);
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
        r.posting_date,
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
      open?.due.length ?? null,
    ]);
  }
  if (!available) throw Error("No customer data");
  const dueRows = milestones.flatMap((group) => group.rows);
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
          "فواتير بلغت حد المتابعة أمس · " + dueRows.length,
          ...milestones
            .filter((g) => g.rows.length)
            .map(
              (g) =>
                (g.days === 91 ? "91 يوم (فوق 90)" : g.days + " يوم") +
                " · عدد الفواتير " +
                g.rows.length +
                " · المتبقي " +
                totals(g.amounts),
            ),
        ]
      : []),
    ...(riskBranches ? ["فواتير بيع لعملاء عليهم دين سابق عند الإقفال · " + risk.length] : []),
    "العميل ينحسب مرة لكل فرع. العمر من تاريخ الفاتورة.",
  ];
  const message = summary.map((line) => {
    if (line.startsWith("غير متاح")) return "⚠️ " + line;
    if (line.startsWith("البيع قبل")) return "\n🛒 *" + line + "*";
    if (line.startsWith("التحصيل")) return "\n💰 *" + line + "*";
    if (line.startsWith("فواتير بلغت")) return "\n📌 *" + line + "*";
    if (line.startsWith("فواتير بيع")) return "\n⚠️ " + line;
    return line;
  });
  const sections: NonNullable<ReportExport["sections"]> = [];
  function section(title: string, columns: string[], rows: Rows) {
    for (let i = 0; i < rows.length; i += 180)
      sections.push({ title: title + (i ? " · تابع" : ""), columns, rows: rows.slice(i, i + 180) });
  }
  section("بلغت حد المتابعة", ["العميل", "الفرع", "الفاتورة", "تاريخ البيع", "الأيام", "المتبقي"], dueRows);
  const saleHeaders = ["العميل", "الفرع", "الفاتورة", "الإجمالي", "المتبقي منها", "المندوب"];
  section("أول شراء في الفرع", saleHeaders, purchases);
  section("شراء مع مديونية سابقة", saleHeaders, risk);
  section("باقي فواتير البيع", saleHeaders, otherSales);
  section("سندات قبض العملاء", ["العميل", "الفرع", "السند", "المقبوض", "تاريخ القبض"], payments);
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
    columns: ["الفرع", "المشترون", "جدد", "فواتير البيع", "القبض", "فواتير للمتابعة"],
    rows: overview,
    sections,
  };
  return { report, message };
}
