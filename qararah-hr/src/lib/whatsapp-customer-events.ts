// Pure presentation and ageing rules shared by the QR worker and its offline preview.
export type Sale = {
  name: string;
  posting_date: string;
  customer: string;
  customer_name: string;
  customer_group: string;
  currency: string;
  grand_total: number;
  outstanding_amount: number;
  party_account_currency: string;
};
export type Receipt = {
  name: string;
  posting_date: string;
  party: string;
  party_name: string;
  paid_amount: number;
  paid_from_account_currency: string;
};
export const money = (amount: number, unit: string) => {
  if (!Number.isFinite(amount) || !/^[A-Z]{3}$/.test(unit)) throw Error("Unknown currency or amount");
  return amount.toLocaleString("en-US", { maximumFractionDigits: 3 }) + " " + unit;
};
export function daysOpen(invoice: Pick<Sale, "posting_date">, today: string) {
  return Math.floor((Date.parse(today) - Date.parse(invoice.posting_date)) / 86400000);
}
export function ageBand(days: number) {
  return days > 90
    ? "🔴 فوق 90"
    : days === 90
      ? "🔴 90"
      : days >= 60
        ? "🟠 60–89"
        : days >= 30
          ? "🟡 30–59"
          : null;
}
export function agedInvoices(open: Sale[], today: string) {
  const lines: string[] = [];
  const totals = new Map<string, { sum: number; count: number; unit: string }>();
  for (const row of open) {
    if (!(row.outstanding_amount > 0)) continue;
    const days = daysOpen(row, today);
    const band = ageBand(days);
    if (!band) continue;
    const unit = row.party_account_currency;
    const key = band + " يوم · " + unit;
    const total = totals.get(key) ?? { sum: 0, count: 0, unit };
    total.sum += row.outstanding_amount;
    total.count++;
    totals.set(key, total);
    if ([30, 60, 90, 91].includes(days)) {
      lines.push(
        band.split(" ")[0] +
          " " +
          (days === 91 ? "فوق 90 يوم" : days + " يوم") +
          " · " +
          (row.customer_name || row.customer) +
          " · " +
          row.name +
          " · " +
          money(row.outstanding_amount, unit),
      );
    }
  }
  return {
    lines,
    totals: [...totals].map(([key, v]) => key + " · " + v.count + " فاتورة · " + money(v.sum, v.unit)),
  };
}
export function saleAlert(branch: string, invoice: Sale, first: boolean, older: Sale[], rep?: string) {
  if (!first && !older.length) return "";
  return [
    first ? "🟢 *أول شراء في الفرع*" : "⚠️ *شراء جديد مع دين سابق*",
    branch + " · " + invoice.posting_date,
    invoice.customer_name || invoice.customer,
    "فاتورة " + invoice.name,
    "قيمة الفاتورة " + money(invoice.grand_total, invoice.currency),
    "المتبقي منها " + money(invoice.outstanding_amount, invoice.party_account_currency),
    rep ? "المندوب " + rep : "",
    older.length ? "فواتير سابقة مفتوحة بعمر 30 يوم أو أكثر · " + older.length : "",
  ]
    .filter(Boolean)
    .join("\n");
}
export function receiptAlert(branch: string, row: Receipt, open: Sale[] | null) {
  const unit = row.paid_from_account_currency;
  const current = open?.filter(
    (i) => i.customer === row.party && i.party_account_currency === unit && i.outstanding_amount > 0,
  );
  const remaining = current?.reduce((n, i) => n + i.outstanding_amount, 0);
  return [
    "💵 *دفعة عميل*",
    branch + " · " + row.posting_date,
    row.party_name || row.party,
    "سند " + row.name,
    "المقبوض " + money(row.paid_amount, unit),
    remaining === undefined
      ? "الرصيد غير متاح"
      : remaining === 0
        ? "✅ ما فيش فواتير بيع مفتوحة بنفس العملة في الفرع"
        : "المتبقي على الفواتير في الفرع " + money(remaining, unit),
  ].join("\n");
}
export function customerSample() {
  const bill: Sale = {
    customer: "demo",
    customer_name: "شركة المثال",
    customer_group: "",
    posting_date: "2026-03-01",
    name: "DEMO-001",
    grand_total: 15000,
    currency: "LYD",
    party_account_currency: "LYD",
    outstanding_amount: 10000,
  };
  const branch = "عين زارة";
  const receipt: Receipt = {
    name: "DEMO-002",
    party: bill.customer,
    party_name: bill.customer_name,
    posting_date: "2026-03-10",
    paid_amount: 4000,
    paid_from_account_currency: "LYD",
  };
  const ages = agedInvoices(
    [30, 60, 90, 91].map((days, i) => ({
      ...bill,
      name: "DEMO-10" + i,
      customer_name: "عميل تجريبي " + (i + 1),
      outstanding_amount: [3500, 7000, 4250, 6000][i],
      posting_date: new Date(Date.parse("2026-06-01") - days * 86400000).toISOString().slice(0, 10),
    })),
    "2026-06-01",
  );
  return [
    "*قرارة 365 · تجربة إشعارات العملاء*",
    "بيانات وهمية للتجربة فقط",
    saleAlert(branch, bill, true, [], "مندوب تجريبي"),
    receiptAlert(branch, receipt, [{ ...bill, outstanding_amount: 6000 }]),
    "*متابعة الفواتير المفتوحة · " + branch + "*\n" + ages.lines.join("\n"),
  ].join("\n\n");
}
