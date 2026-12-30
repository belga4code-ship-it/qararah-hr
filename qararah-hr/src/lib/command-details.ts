export const details = {
  sales: "صافي المبيعات",
  payments: "التحصيل",
  debts: "مديونية الزبائن الفعلية",
  profit: "صافي الربح",
  invoices: "الفواتير",
} as const;
export type DetailKind = keyof typeof details;
export const views = { branches: "الفروع", customers: "العملاء", reps: "المندوبون", items: "الأصناف" } as const;
export type View = keyof typeof views;
export type Line = {
  cells: (string | number | null)[];
  value: number;
  group?: string;
  rep?: string;
  days?: number | null;
  invoice?: string;
  debt?: {
    code: string;
    opening: number | null;
    purchases: number | null;
    receipts: number | null;
    trend: string;
  };
};
export type DetailResult = { currency: string; rows: Line[]; total: number; warnings: string[] };
export function headers(kind: DetailKind, view: View) {
  switch (kind) {
    case "sales":
      return [views[view], "المبيعات", "المرتجعات", "الصافي", "الصافي السابق", "النمو %"];
    case "payments":
      return ["سند القبض", "التاريخ", "العميل", "المندوب حسب المجموعة", "طريقة الدفع", "التحصيل"];
    case "invoices":
      return ["الفاتورة", "التاريخ", "العميل", "المجموعة", "الصافي", "الإجمالي"];
    case "profit":
      return ["الحساب أو البند", "قيمة الفترة"];
    case "debts":
      return [
        "العميل",
        "المجموعة",
        "دين أول السنة",
        "مشتريات الفترة",
        "المقبوض",
        "دين نهاية الفترة",
        "الاتجاه",
        "تاريخ آخر سند قبض",
        "قيمة آخر سند قبض",
        "أيام دون سداد",
        "تاريخ آخر شراء",
        "قيمة آخر شراء",
      ];
  }
}
export const itemHeaders = ["الصنف", "الوحدة", "الكمية", "سعر الوحدة الصافي", "الصافي"];
export function inAge(days: number | null | undefined, age: string) {
  if (!age) return true;
  if (days == null) return days === null && age === "none";
  return days >= Number(age) && (age === "90" || days < Number(age) + 30);
}

export function salesRows() {
  const map = new Map<string, { name: string; sales: number; returns: number; prior: number }>();
  return {
    add(id: string, name: string, net: number, returned: boolean, prior: boolean) {
      const row = map.get(id) ?? { name, sales: 0, returns: 0, prior: 0 };
      if (prior) row.prior += net;
      else if (returned) row.returns -= net;
      else row.sales += net;
      map.set(id, row);
    },
    lines(available: boolean): Line[] {
      return [...map.values()].map((r) => {
        const value = r.sales - r.returns;
        return {
          value,
          cells: [
            r.name,
            r.sales,
            r.returns,
            value,
            available ? r.prior : null,
            available && r.prior > 0 ? ((value - r.prior) * 100) / r.prior : null,
          ],
        };
      });
    },
  };
}

export const movementHeaders = [
  "الشهر",
  "رصيد البداية",
  "المشتريات",
  "المقبوض",
  "السداد الدفتري",
  "المرتجعات",
  "تسويات وأخرى",
  "رصيد النهاية",
];
export function debtTrend(
  balance: number,
  opening: number | null,
  invoices: number | null,
  receipts: number | null,
) {
  const delta = opening == null ? null : Math.round((balance - opening) * 1000);
  const direction = delta == null ? "غير متاح" : delta > 0 ? "ترتفع" : delta < 0 ? "تنخفض" : "ثابتة";
  return invoices != null && invoices >= 2 && receipts === 0 ? direction + " · شراء متكرر دون سداد" : direction;
}

// Percentages on landscape A4, in the same RTL order as the exported debt columns.
export const debtWidths = [6, 14, 9, 7, 7, 7, 8, 7, 8, 7, 5, 8, 7];
const dinars = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
export function debtDisplay(v: string | number | null) {
  return typeof v === "number" ? dinars.format(Math.abs(v) < 0.5 ? 0 : v) : (v ?? "—");
}
