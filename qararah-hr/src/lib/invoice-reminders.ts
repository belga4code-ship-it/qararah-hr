export type OpenBill = {
  name: string;
  customer: string;
  customer_name: string;
  customer_group: string;
  posting_date: string;
  outstanding_amount: string | number;
  party_account_currency: string;
};

type Due = { id: string; days: number; remaining: string };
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

export function invoiceReminders(branch: string, today: string, bills: OpenBill[], tameerTest = false) {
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
    if (tameerTest && ![15, 30, 45].includes(days)) continue;
    if (days < 15 || days % 15 !== 0 || Math.round(value * 1000) <= 0) continue;
    const group = groups.get(bill.customer) ?? {
      name: clean(bill.customer_name || bill.customer),
      items: [] as Due[],
    };
    const remaining =
      value.toLocaleString("en-US", { maximumFractionDigits: 3 }) + " " + (unit === "LYD" ? "د.ل" : unit);
    group.items.push({ id: clean(bill.name), remaining, days });
    groups.set(bill.customer, group);
  }
  const ordered = [...groups.values()]
    .map((g) => ({ ...g, items: g.items.sort((a, b) => b.days - a.days) }))
    .sort((a, b) => b.items[0].days - a.items[0].days);
  if (tameerTest) {
    // Put a representative of each available age in the first test message.
    const sample = new Set<typeof ordered[number]>();
    for (const age of [45, 30, 15]) {
      const client = ordered.find(g => g.items.some(item => item.days === age));
      if (client) sample.add(client);
    }
    ordered.sort((a, b) => Number(sample.has(b)) - Number(sample.has(a)));
  }
  const managers: string[] = [];
  const header = "متابعة التحصيل · " + branch + "\n" + today + " · الأيام من تاريخ إصدار الفاتورة";
  let message = header,
    count = 0;
  for (const [index, { name, items }] of ordered.entries()) {
    const title = index + 1 + ". " + name;
    const action = request(items[0].days);
    const lines = items.map((b) => b.id + " · " + b.days + " يومًا · المتبقي " + b.remaining);
    const block = [title, ...lines, action].join("\n");
    if (count === 10 || (count && message.length + block.length > 3700)) {
      managers.push(message);
      message = header;
      count = 0;
    }
    message += "\n\n" + title;
    for (const line of lines) {
      if (message.length + line.length + action.length > 3900) {
        managers.push(message);
        message = header + "\n\n" + title + " (تابع)";
        count = 0;
      }
      message += "\n" + line;
    }
    message += "\n" + action;
    count++;
  }
  if (count) managers.push(message);
  return {
    branch,
    today,
    customers: ordered.length,
    managers,
    invalid,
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
