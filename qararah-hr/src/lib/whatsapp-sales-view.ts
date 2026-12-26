import type { ReportExport } from "./whatsapp-report-export";

const value = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? v.toLocaleString("en-US") : "غير متاح";
export function salesView(key?: string) {
  if (key === "items" || key === "buyers") {
    const column = key === "items" ? "الصنف" : "العميل";
    return {
      label: key === "items" ? "أبرز الأصناف" : "أبرز العملاء",
      describe(report: ReportExport) {
        const section = report.sections?.find((s) => s.columns.includes(column));
        if (!section?.rows.length) return ["ما فيش ترتيب متاح للفترة المختارة."];
        const output: string[] = [];
        for (const [branch] of report.rows) {
          const rows = section.rows.filter((row) => row[0] === branch).slice(0, 3);
          output.push(
            "📍 " + branch,
            ...rows.map(
              ([, currency, name, sales], i) =>
                i + 1 + ". " + name + " · " + value(sales) + " " + (currency || "عملة غير محددة"),
            ),
          );
          if (!rows.length) output.push("ما فيش ترتيب متاح.");
        }
        return output;
      },
    };
  }
  if (key === "receipts" || key === "returns") {
    const column = key === "receipts" ? "المقبوضات" : "قيمة المرتجعات";
    return {
      label: column,
      describe(report: ReportExport) {
        return report.rows.map(
          (row) =>
            row[0] + " · " + value(row[report.columns.indexOf(column)]) + " " + (row[1] || "عملة غير محددة"),
        );
      },
    };
  }
  return null;
}

// Only use charts already verified by the center as single currency.
export function branchBars(report: ReportExport) {
  const values = report.chart;
  if (!values || values.length < 2 || values.some((v) => !Number.isFinite(v.value) || v.value < 0)) return [];
  const max = Math.max(...values.map((v) => v.value));
  if (max <= 0) return [];
  return [
    "مبيعات الفروع مقارنة بالأعلى",
    ...values.map((v) => {
      const count = Math.round(8 * (v.value / max));
      return v.label + " " + "▰".repeat(count) + "▱".repeat(8 - count);
    }),
  ];
}
