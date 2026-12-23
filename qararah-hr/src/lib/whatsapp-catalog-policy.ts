export type CatalogBranchId = "gr" | "ain_zara" | "tameer" | "wadi_al_rabee" | "misrata" | "enbaak" | "sabaa_ceram" | "sabaa_vip";
export type CatalogColor = "white" | "black";
export const catalogBranches: { id: CatalogBranchId; label: string; access: string; aliases: string[] }[] = [
  { id: "gr", label: "الحامية GR", access: "gr", aliases: ["الحاميه gr", "الحاميه", "gr", "جي ار", "الجي ار"] },
  { id: "ain_zara", label: "عين زاره", access: "ain_zara", aliases: ["عين زاره", "عين زارا"] },
  { id: "tameer", label: "التعمير", access: "tameer", aliases: ["التعمير"] },
  { id: "wadi_al_rabee", label: "وادي الربيع", access: "wadi_al_rabee", aliases: ["وادي الربيع"] },
  { id: "misrata", label: "مصراتة - الفرع الرئيسي", access: "holding", aliases: ["مصراته", "مصراته - الفرع الرئيسي", "الرئيسي", "الفرع الرئيسي"] },
  { id: "enbaak", label: "انباك", access: "enbaak", aliases: ["انباك", "النباك", "الباك", "باك"] },
  { id: "sabaa_ceram", label: "السبعة السيمافرو", access: "sabaa", aliases: ["السبعه السيمافرو", "السيمافرو", "سيمافرو"] },
  { id: "sabaa_vip", label: "السبعة VIP", access: "sabaa", aliases: ["السبعه vip", "vip", "في اي بي"] },
];
const norm = (s: string) => s.normalize("NFKC").replace(/[\u064B-\u065F\u0670ـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").toLowerCase().replace(/\s+/g, " ").trim();
export function isCatalogChoice(text: string) { return ["vip", "في اي بي", "السيمافرو", "سيمافرو"].includes(norm(text)); }
export function isCatalogRequest(text: string) { return /^(?:كتالوج|الكتالوج)(?:\s|$)/i.test(norm(text)) || isCatalogChoice(text); }
export function parseCatalogRequest(text: string, userBranch: string) {
  let part = norm(text).replace(/^(?:كتالوج|الكتالوج)\s*/, "").replace(/^فرع\s+/, "").trim();
  const color: CatalogColor | null = /(?:^|\s)(?:ابيض|الابيض)(?:\s|$)/.test(part) ? "white" : /(?:^|\s)(?:اسود|الاسود)(?:\s|$)/.test(part) ? "black" : null;
  part = part.replace(/(?:^|\s)(?:ابيض|الابيض|اسود|الاسود)(?=\s|$)/g, " ").trim();
  if (part === "السبعه" || part === "سبعه" || (!part && userBranch === "sabaa")) return { kind: "ask_sabaa" as const };
  const branch = part ? catalogBranches.find(b => b.aliases.includes(part)) : catalogBranches.find(b => b.access === userBranch && userBranch !== "holding");
  if (!branch) return { kind: "unknown" as const };
  if (userBranch !== "holding" && userBranch !== branch.access) return { kind: "denied" as const };
  return { kind: "catalog" as const, branch, colors: color ? [color] : ["white", "black"] as CatalogColor[] };
}
export function identifyCatalogFile(name: string) {
  const match = /^قرارة — (.+) — كتالوج الخامات — (أبيض|أسود) — (20\d\d-\d\d-\d\d)\.pdf$/u.exec(name);
  const branch = match && catalogBranches.find(b => b.label === match[1]);
  return branch && match ? { branch, color: (match[2] === "أبيض" ? "white" : "black") as CatalogColor, date: match[3] } : null;
}
