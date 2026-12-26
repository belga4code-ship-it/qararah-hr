import { toWesternDigits } from "@/lib/whatsapp-branch-dialogue-policy";

export function centerInput(raw: string) {
  return toWesternDigits(raw)
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[؟?!.,،]+$/, "")
    .trim()
    .toLowerCase();
}
export const legacyRequests = new Map([
  ["شن بعنا اليوم", "4"],
  ["كم بعنا اليوم", "4"],
  ["شن بعنا الشهر هذا", "5"],
  ["شن عندنا ديون", "2"],
  ["قداش عندنا فلوس برا", "2"],
  ["وريني الغياب", "0"],
  ["قارنلي الفروع", "7"],
  ["شن عندنا مخزون", "1"],
  ["وريني المخزون", "1"],
]);
export const starts = new Map([
  ["القائمه", "home"],
  ["السلام عليكم", "home"],
  ["السلام عليكم ورحمه الله", "home"],
  ["مركز المبيعات", "sales"],
  ["مركز قياده المبيعات", "sales"],
  ["قداش حصلنا", "sales"],
  ["اداء المندوبين", "reps"],
  ["مركز اداء المندوبين", "reps"],
  ["من اقوى بياع", "best"],
  ["من اقوى مندوب", "best"],
  ["شن بعنا الشهر اللي فات", "last"],
]);
export function isCenterInput(raw: string) {
  const s = centerInput(raw);
  return (
    starts.has(s) ||
    legacyRequests.has(s) ||
    /^(رجوع|الغاء|خروج|pdf|excel|اكسل|مندوب \d{1,4}|\d{1,2}|20\d\d-\d\d(?:-\d\d 20\d\d-\d\d-\d\d)?)$/.test(s)
  );
}
