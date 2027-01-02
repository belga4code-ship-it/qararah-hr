export type OpenBill = {
  name: string;
  customer: string;
  customer_name: string;
  customer_group: string;
  posting_date: string;
  outstanding_amount: string | number;
  party_account_currency: string;
};

type Due = { id: string; days: number; unit: string; mills: number };
const clean = (text: string) => text.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, " ").trim();
function calendar(date: string) {
  const ms = Date.parse(date);
  return /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date
    ? ms
    : NaN;
}
function request(age: number) {
  if (age === 15) return "اتصل بالزبون وذكّره بالسداد.";
  if (age === 30) return "اتصل اليوم وحدّد موعد السداد.";
  if (age === 45) return "تابع اليوم وثبّت موعد السداد كتابةً.";
  if (age === 60) return "متابعة عاجلة. راجع سبب عدم السداد واتفق على خطة تحصيل.";
  if (age === 75) return "راجع خطة التحصيل اليوم ووثّق نتيجة الاتصال.";
  return "ارفع الحالة للإدارة اليوم مع آخر إجراء وموعد السداد المقترح.";
}

type Counts = { customers: number; invoices: number; balances: { unit: string; value: number }[] };
export type InvoiceSummary = Counts & {
  branch: string;
  today: string;
  test: boolean;
  rows: (Counts & { age: number; label: string })[];
};
function ageLabel(age: number) {
  return age === 15
    ? "تذكير بالسداد"
    : age === 30
      ? "متابعة السداد"
      : age >= 90
        ? "رفع للإدارة"
        : age === 75
          ? "مراجعة خطة التحصيل"
          : "متابعة عاجلة";
}

function money(value: number, unit: string) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 3 }) + " " + (unit === "LYD" ? "د.ل" : unit);
}

export function invoiceReminders(
  branch: string,
  today: string,
  bills: OpenBill[],
  exactMilestones: boolean,
  balances: ReadonlyMap<string, ReadonlyMap<string, number>>,
) {
  const now = calendar(today);
  if (!Number.isFinite(now)) throw Error("Invalid day");
  const groups = new Map<string, { name: string; items: Due[] }>();
  const seen = new Set<string>();
  let invalid = 0;
  for (const bill of bills) {
    if (seen.has(bill.name)) continue;
    seen.add(bill.name);
    const posted = calendar(bill.posting_date);
    const value = Number(bill.outstanding_amount),
      unit = bill.party_account_currency;
    if (
      !bill.customer ||
      !bill.name ||
      !Number.isFinite(posted) ||
      posted > now ||
      !Number.isFinite(value) ||
      !unit ||
      !/^[A-Z]{3}$/.test(unit)
    ) {
      invalid++;
      continue;
    }
    const days = (now - posted) / 86400000;
    if (exactMilestones && ![15, 30, 45].includes(days)) continue;
    if (days < 15 || days % 15 !== 0 || Math.round(value * 1000) <= 0) continue;
    const group = groups.get(bill.customer) ?? {
      name: clean(bill.customer_name || bill.customer),
      items: [] as Due[],
    };
    group.items.push({ id: clean(bill.name), days, unit, mills: Math.round(value * 1000) });
    groups.set(bill.customer, group);
  }
  // Allocate the branch ledger balance once per account and currency, before sampling or pagination.
  // The allocation is a collection limit only; it does not change ERP invoice balances.
  let unverified = 0;
  const ordered = [];
  for (const [code, group] of groups) {
    const accounts = balances.get(code);
    const available = new Map<string, number>();
    const totals: string[] = [];
    for (const [unit, balance] of accounts ?? []) {
      const mills = Math.round(balance * 1000);
      if (!Number.isSafeInteger(mills)) continue;
      available.set(unit, mills);
      if (mills > 0) totals.push(money(mills / 1000, unit));
    }
    const items: Due[] = [];
    group.items.sort((a, b) => b.days - a.days || a.id.localeCompare(b.id));
    for (const item of group.items) {
      const left = available.get(item.unit);
      if (left === undefined) {
        unverified++;
        continue;
      }
      if (left <= 0) continue;
      const mills = Math.min(item.mills, left);
      items.push({ ...item, mills });
      available.set(item.unit, left - mills);
    }
    if (items.length)
      ordered.push({ name: group.name, items, total: "\n📌 إجمالي دين الزبون بالفرع " + totals.join(" · ") });
  }
  ordered.sort((a, b) => b.items[0].days - a.items[0].days);
  if (exactMilestones) {
    // Put a representative of each available age in the first test message.
    const sample = new Set<(typeof ordered)[number]>();
    for (const age of [45, 30, 15]) {
      const client = ordered.find((g) => g.items.some((item) => item.days === age));
      if (client) sample.add(client);
    }
    ordered.sort((a, b) => Number(sample.has(b)) - Number(sample.has(a)));
  }
  const managers: string[] = [];
  const summaries: InvoiceSummary[] = [];
  let page: { customer: number; item: Due }[] = [];
  function finish(message: string) {
    const rows = new Map<number, typeof page>();
    for (const entry of page) {
      const age = entry.item.days;
      if (!rows.has(age)) rows.set(age, []);
      rows.get(age)!.push(entry);
    }
    function totals(entries: typeof page) {
      const amounts = new Map<string, number>();
      for (const { item } of entries) amounts.set(item.unit, (amounts.get(item.unit) ?? 0) + item.mills);
      return {
        customers: new Set(entries.map((e) => e.customer)).size,
        invoices: entries.length,
        balances: Array.from(amounts, ([unit, mills]) => ({ unit, value: mills / 1000 })),
      };
    }
    summaries.push({
      branch,
      today,
      test: exactMilestones,
      ...totals(page),
      rows: Array.from(rows, ([age, entries]) => ({ age, label: ageLabel(age), ...totals(entries) })),
    });
    managers.push(message);
    page = [];
  }
  const date = today.split("-").reverse().join("/");
  const header = `📊 *متابعة التحصيل – ${branch}*\n📅 \u2066${date}\u2069\nالأيام من تاريخ إصدار الفاتورة`;
  for (let start = 0; start < ordered.length; start += 10) {
    // Pick distinct customers first, then group their invoices by age within this message.
    const batch = ordered.slice(start, start + 10);
    const ages = new Set(batch.flatMap((g) => g.items.map((item) => item.days)));
    let message = header;
    for (const age of [...ages].sort((a, b) => b - a)) {
      const label = ageLabel(age);
      const color = age === 15 ? "🟢" : age === 30 ? "🟠" : "🔴";
      const section = `\n\n${color} *${age} يومًا – ${label}*\n📞 ${request(age)}`;
      let first = true;
      for (const [customer, { name, items, total }] of batch.entries()) {
        let showName = true;
        for (const item of items) {
          if (item.days !== age) continue;
          const client = `\n\n👤 *${name}*`;
          const heading = client + (page.some((entry) => entry.customer === customer) ? "" : total);
          const line = `\n💰 المطلوب للتحصيل ${money(item.mills / 1000, item.unit)}\n📄 \u2066${item.id}\u2069`;
          const addition = (first ? section : "") + (showName ? heading : "") + line;
          if (message.length + addition.length > 3800 && message !== header) {
            finish(message);
            message = header + section + client + total + line;
          } else {
            message += addition;
          }
          page.push({ customer, item });
          first = showName = false;
        }
      }
    }
    finish(message);
  }
  return {
    branch,
    today,
    customers: ordered.length,
    managers,
    summaries,
    invalid,
    unverified,
    invoices: ordered.reduce((n, g) => n + g.items.length, 0),
  };
}

export const reminderBranches = [
  ["gr", "الجي آر الحامية"],
  ["sabaa", "السبعة"],
  ["ain_zara", "عين زارة"],
  ["enbaak", "انباك"],
  ["wadi_al_rabee", "وادي الربيع"],
  ["misrata_cut", "مصنع القص GRF"],
  ["misrata_cut_new", "مصنع القص الجديد GRW"],
  ["tameer", "التعمير"],
] as const;
