import type { SalesReport } from "./erpnext-sales";

export type SalesRow = SalesReport["rows"][number];
export type Ranking = "all" | "top10" | "bottom10" | "top20" | "bottom20";
export const rankingNames: Record<Ranking, string> = {
  all: "كل الأصناف", top10: "أعلى 10", bottom10: "أقل 10", top20: "أعلى 20", bottom20: "أقل 20",
};

export function itemCategory(row: SalesRow) {
  const prefix = String(row.entity ?? "").trim().charAt(0);
  return ({ "1": "جملة", "4": "قص مخصوص", "3": "خدمات" } as Record<string, string>)[prefix] || "غير مصنف";
}

export function itemUnit(row: SalesRow) {
  const raw = String(row.stock_uom ?? "").trim();
  const unit = raw.toLowerCase().replace(/[\s._-]/g, "");
  if (["m2", "m²", "sqm", "sqmeter", "squaremeter", "squaremeters", "م2", "م²", "مترمربع", "مترمربّع"].includes(unit)) return "متر مربع";
  if (["m", "lm", "meter", "meters", "metre", "metres", "linearmeter", "runningmeter", "م", "متر", "مترطولي", "مترطولى", "مط"].includes(unit)) return "متر طولي";
  return raw || "وحدة غير محددة";
}

export function selectSalesRows(report: SalesReport, ranking: Ranking, excludeSmall: boolean, category = "الكل") {
  if (report.filters.group !== "Item") return report.rows;
  let rows = report.rows.filter(row => row.entity != null && String(row.entity).trim() !== "" &&
    !["total", "grand total", "الإجمالي", "المجموع"].includes(String(row.entity).trim().toLowerCase()));
  if (category !== "الكل") rows = rows.filter(row => itemCategory(row) === category);
  if (excludeSmall) rows = rows.filter(row => {
    const unit = itemUnit(row);
    if (itemCategory(row) === "خدمات" || !["متر طولي", "متر مربع"].includes(unit)) return true;
    return typeof row.sales_quantity !== "number" || row.sales_quantity >= 1;
  });
  if (ranking === "all") return rows;
  const direction = ranking.startsWith("top") ? -1 : 1;
  return [...rows].sort((a, b) => direction * (Number(a.total || 0) - Number(b.total || 0)) ||
    String(a.entity).localeCompare(String(b.entity), "ar")).slice(0, ranking.endsWith("20") ? 20 : 10);
}

export function salesSections(report: SalesReport, rows: SalesRow[]) {
  if (report.filters.group !== "Item") return [{ name: "تحليل المبيعات", rows }];
  const sections = new Map<string, SalesRow[]>();
  for (const row of rows) {
    const category = itemCategory(row);
    const name = category === "خدمات" ? category : category + " — " + itemUnit(row);
    if (!sections.has(name)) sections.set(name, []);
    sections.get(name)!.push(row);
  }
  return [...sections].map(([name, items]) => ({ name, rows: items }));
}
