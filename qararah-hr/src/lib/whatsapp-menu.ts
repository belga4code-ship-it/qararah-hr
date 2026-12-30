import { canRunCommand, reportTypes, type helpMenu } from "@/lib/whatsapp-report-policy";

type Item = { id: string; label: string; action: string };
const sections = [
  ["1", "📊 ملخص اليوم", "brief"],
  ["2", "💰 المبيعات", "sales", "4", "5", "7", "3", "yesterday", "items", "buyers", "returns"],
  ["3", "🏆 أداء المندوبين", "reps"],
  ["4", "💳 المديونية والتحصيل", "2", "10", "topDebts", "receipts"],
  ["5", "📦 المخزون", "1", "6"],
  ["6", "👥 مجموعات العملاء", "8", "10"],
  ["7", "🕘 الموارد البشرية", "0"],
  ["8", "📈 ربحية مجموعات العملاء", "9"],
  ["9", "📚 الكتالوجات", "catalog"],
  ["10", "⭐ تقاريري المفضلة", "favorites"],
];
const labels: Record<string, string> = {
  sales: "مركز قيادة المبيعات",
  yesterday: "مبيعات أمس",
  items: "أبرز الأصناف",
  buyers: "أبرز العملاء",
  returns: "المرتجعات",
  reps: "أداء المندوبين",
  topDebts: "مديونية الزبائن الفعلية · صورة وPDF",
  receipts: "مقبوضات العملاء من مركز المبيعات",
  catalog: "كتالوجات الفروع",
  brief: "ملخص اليوم",
  favorites: "المفضلة",
};
export function menuFor(user: Parameters<typeof helpMenu>[0], commands: Parameters<typeof helpMenu>[1]) {
  const keys = new Set(commands.filter((c) => canRunCommand(user, c)).map((c) => c.report_key));
  const items: Item[] = [];
  const choices = new Map<string, Item[]>();
  for (const [id, label, ...entries] of sections) {
    const list: Item[] = [];
    for (const [position, action] of entries.entries()) {
      const legacy = reportTypes.find((r) => r.number === action);
      const permitted = action === "topDebts"
        ? commands.some(c => c.branch_id !== "holding" && c.report_key === "customer_group_collections" && canRunCommand(user, c))
        : legacy
        ? keys.has(legacy.key)
        : action === "catalog" ||
          (action === "reps"
            ? keys.has("reps_center")
            : action === "favorites"
              ? keys.has("reps_center") || keys.has("sales_center")
              : keys.has("sales_center"));
      if (permitted) list.push({ id: String(position + 1), action, label: legacy?.label || labels[action] });
    }
    if (!list.length) continue;
    choices.set(id, list);
    items.push({ id, label, action: list.length === 1 ? list[0].action : "section" });
  }
  return { items, choices };
}
export const lines = (items: Item[]) => items.map((x) => x.id + ". " + x.label).join("\n");
