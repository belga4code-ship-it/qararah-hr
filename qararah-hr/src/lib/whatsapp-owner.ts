import type { ReportExport } from "./whatsapp-report-export";

const actions = [
  ["1", "مبيعات اليوم", "today", "sales_center"],
  ["2", "تحصيل اليوم", "receipts", "sales_center"],
  ["3", "الفلوس اللي لينا", "debt", "receivables"],
  ["4", "أرباح مجموعات العملاء", "profit", "customer_group_profit"],
  ["5", "مبيعات كل فرع", "branches", "sales_center"],
  ["6", "مندوبين الشهر", "reps", "reps_center"],
  ["7", "كل التقارير", "all", ""],
];
export function ownerMenu(keys: Set<string>) {
  const entries = actions.filter(([, , , key]) => !key || keys.has(key));
  return {
    text: entries.map(([id, label]) => "*" + id + "*   " + label).join("\n\n"),
    choice: (n: string) => entries.find(([id]) => id === n)?.[2],
  };
}

function amount(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

// Summarize only comparable rows. An unknown currency must never enter another branch's total.
export function ownerSummary(report: ReportExport, action: string) {
  const index = (key: string) => report.columns.indexOf(key);
  const units = new Map<string, ReportExport["rows"]>();
  const output: string[] = [];
  const fields =
    action === "receipts"
      ? ["المقبوضات"]
      : action === "branches"
        ? ["صافي المبيعات"]
        : ["صافي المبيعات", "المقبوضات"];
  for (const row of report.rows) {
    const currency = row[index("العملة")];
    if (typeof currency !== "string" || !currency.trim()) {
      output.push(String(row[index("الفرع")]) + " — العملة غير متاحة");
      continue;
    }
    const group = units.get(currency) || [];
    group.push(row);
    units.set(currency, group);
  }
  for (const [unit, group] of units) {
    const suffix = unit === "LYD" ? "دينار ليبي" : unit;
    for (const field of fields) {
      const values = group
        .map((r) => r[index(field)])
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      const title = field === "المقبوضات" ? "قداش حصّلنا" : "صافي المبيعات";
      output.push(
        title +
          "\n*" +
          (values.length ? amount(values.reduce((a, b) => a + b, 0)) + " " + suffix : "غير متاح") +
          "*",
      );
      if (values.length !== group.length)
        output.push("⚠️ البيانات متاحة لـ " + values.length + " من " + group.length + " فروع.");
      if (action === "branches" || action === "receipts")
        for (const row of group) {
          const v = row[index(field)];
          output.push(
            String(row[index("الفرع")]) +
              "  ·  " +
              (typeof v === "number" && Number.isFinite(v) ? amount(v) : "غير متاح"),
          );
        }
    }
  }
  if (!output.length) output.push("ما فيش بيانات متاحة للتقرير.");
  return output.join("\n\n");
}
