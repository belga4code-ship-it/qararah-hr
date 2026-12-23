export const branchOptions = [
  { number: "1", id: "holding", label: "الرئيسي (القابضة)", aliases: ["الرئيسي", "القابضة", "قرارة القابضة"] },
  { number: "2", id: "gr", label: "الجي آر", aliases: ["الجي ار", "الجي آر", "جي ار", "gr", "الحامية"] },
  { number: "3", id: "enbaak", label: "انباك", aliases: ["انباك", "النباك"] },
  { number: "4", id: "tameer", label: "التعمير", aliases: ["التعمير"] },
  { number: "5", id: "ain_zara", label: "عين زارا", aliases: ["عين زارا", "عين زارة"] },
  { number: "6", id: "wadi_al_rabee", label: "وادي الربيع", aliases: ["وادي الربيع"] },
  { number: "7", id: "sabaa", label: "السبعة", aliases: ["السبعة", "السبعه"] },
] as const;
export const regionOptions = [
  { number: "11", label: "جميع فروع طرابلس", ids: ["sabaa", "wadi_al_rabee", "ain_zara"] },
  { number: "12", label: "جميع فروع مصراتة", ids: ["enbaak", "tameer", "gr"] },
] as const;
export const toWesternDigits = (value: string) => {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  return value.normalize("NFKC").replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10)).trim();
};
export function branchChoice(value: string) {
  const number = toWesternDigits(value);
  const branch = branchOptions.find(item => item.number === number);
  if (branch) return { label: branch.label, ids: [branch.id] as string[] };
  const region = regionOptions.find(item => item.number === number);
  return region ? { label: region.label, ids: [...region.ids] as string[] } : null;
}
export const isBranchDetailMenu = (value: string) => ["تفصيل", "تفاصيل"].includes(value.normalize("NFKC").trim());
export function branchDetailRequest(value: string) {
  const match = /^(?:تفاصيل|تفصيل)\s+(.+)$/i.exec(value.normalize("NFKC").trim());
  if (!match || /^\d+$/.test(toWesternDigits(match[1]))) return null;
  const normalized = match[1].replace(/[\u064B-\u065F\u0670]/g, "").replace(/[أإآ]/g, "ا").toLowerCase().trim();
  return branchOptions.find(option => option.aliases.some(alias =>
    alias.replace(/[أإآ]/g, "ا").toLowerCase() === normalized)) || null;
}
export function branchMenu(allowed: string[], reportLabel: string) {
  const lines = [`حدد الفرع لتقرير ${reportLabel}:`];
  for (const branch of branchOptions) if (allowed.includes(branch.id)) lines.push(`${branch.number}. ${branch.label}`);
  for (const region of regionOptions) if (region.ids.every(id => allowed.includes(id))) lines.push(`${region.number}. ${region.label}`);
  return `${lines.join("\n")}\nأرسل رقم الاختيار، أو «إلغاء» للبدء من جديد. تنتهي القائمة بعد 15 دقيقة.`;
}
