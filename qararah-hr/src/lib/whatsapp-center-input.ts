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
  ["الرئيسيه", "home"],
  ["القائمه الرئيسيه", "home"],
  ["المفضله", "favorites"],
  ["الملخص", "brief"],
  ["الملخص التنفيذي", "brief"],
  ["السلام عليكم", "home"],
  ["السلام عليكم ورحمه الله", "home"],
  ["مركز المبيعات", "sales"],
  ["مبيعات امس", "yesterday"],
  ["شن بعنا امس", "yesterday"],
  ["المقبوضات", "receipts"],
  ["افضل العملاء", "buyers"],
  ["افضل الاصناف", "items"],
  ["المرتجعات", "returns"],
  ["مركز قياده المبيعات", "sales"],
  ["قداش حصلنا", "receipts"],
  ["اداء المندوبين", "reps"],
  ["مركز اداء المندوبين", "reps"],
  ["من اقوى بياع", "best"],
  ["من اقوى مندوب", "best"],
  ["شن بعنا الشهر اللي فات", "last"],
]);
export const healthWords = new Map<string, "quick" | "full" | "activity" | "details">([
  ["فحص الفروع", "quick"],
  ["اتصال الفروع", "quick"],
  ["حاله الفروع", "quick"],
  ["اعاده الفحص", "quick"],
  ["فحص شامل", "full"],
  ["فحص شامل للفروع", "full"],
  ["اخر حركه", "activity"],
  ["تفاصيل الاتصال", "details"],
] as const);
export function isCenterInput(raw: string) {
  const s = centerInput(raw);
  return (
    healthWords.has(s) ||
    starts.has(s) ||
    ownerWords.has(s) ||
    legacyRequests.has(s) ||
    /^(حد \d{1,12}|حذف [1-8]|حفظ|تحديث|تغيير الفرع|تغيير الفتره|رجوع|الغاء|خروج|pdf|excel|اكسل|مندوب \d{1,4}|\d{1,2}|20\d\d-\d\d(?:-\d\d 20\d\d-\d\d-\d\d)?)$/.test(
      s,
    )
  );
}

export const shortcuts = new Map([
  ["00", "الرئيسيه"],
  ["99", "رجوع"],
  ["88", "تغيير الفرع"],
  ["77", "تغيير الفتره"],
  ["55", "pdf"],
  ["44", "excel"],
  ["33", "حفظ"],
  ["22", "تحديث"],
]);

// Short, unambiguous words for the simplified menu. Only route after checking usesSimplifiedReports.
export const ownerWords = new Map([
  ["اداء الشركه", "month"],
  ["اداء الشهر", "month"],
  ["الاسبوع", "week"],
  ["اداء الاسبوع", "week"],
  ["مبيعات الاسبوع", "week"],
  ["شن بعنا الاسبوع هذا", "week"],
  ["الاسبوع اللي فات", "lastWeek"],
  ["الشهر اللي فات", "lastMonth"],
  ["اخر 6 شهور", "six"],
  ["اخر سته شهور", "six"],
  ["من اول السنه", "year"],
  ["السنه", "year"],
  ["فترات اخري", "periods"],
  ["فترات اخرى", "periods"],
  ["فترات سابقه", "previous"],
  ["مقارنه الفروع", "branches"],
  ["الوضع المالي", "finance"],
  ["مجمل الربح", "gross"],
  ["المتابعه والاداره", "manage"],
  ["شن يحتاج متابعه", "attention"],
  ["المتابعه", "attention"],
  ["المزيد", "more"],
  ["الفروع والمندوبين", "team"],
  ["اليوم", "today"],
  ["شن بعنا اليوم", "today"],
  ["كم بعنا اليوم", "today"],
  ["قداش بعنا اليوم", "today"],
  ["وريني مبيعات اليوم", "today"],
  ["قداش حصلنا اليوم", "receipts"],
  ["قداش حصلنا", "receipts"],
  ["تحصيل اليوم", "receipts"],
  ["مبيعات امس", "yesterday"],
  ["شن بعنا امس", "yesterday"],
  ["شن بعنا الشهر هذا", "month"],
  ["المبيعات", "today"],
  ["مبيعات", "today"],
  ["مبيعات اليوم", "today"],
  ["امس", "yesterday"],
  ["الشهر", "month"],
  ["هذا الشهر", "month"],
  ["مبيعات الشهر", "month"],
  ["التحصيل", "receipts"],
  ["تحصيل", "receipts"],
  ["الديون", "debt"],
  ["ديون", "debt"],
  ["الارباح", "profit"],
  ["ارباح", "profit"],
  ["الربح", "profit"],
  ["الفروع", "branches"],
  ["المندوبين", "reps"],
  ["صوره", "image"],
  ["الصوره", "image"],
  ["كل التقارير", "all"],
  ["باقي التقارير", "all"],
]);
