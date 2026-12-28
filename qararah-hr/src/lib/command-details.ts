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
        "المندوب",
        "المديونية",
        "آخر سند قبض",
        "قيمة السند",
        "أيام دون سداد",
        "آخر شراء",
        "قيمة الشراء",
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
