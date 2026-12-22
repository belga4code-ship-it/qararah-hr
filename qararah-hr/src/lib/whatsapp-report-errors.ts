export class ReportFileDeliveryError extends Error {
  readonly fileType: "Excel" | "PDF";
  constructor(fileType: "Excel" | "PDF", cause: unknown) {
    super(`تعذر تجهيز أو إرسال ${fileType}: ${cause instanceof Error ? cause.message : "خطأ غير معروف"}`);
    this.name = "ReportFileDeliveryError";
    this.fileType = fileType;
  }
}

export function publicReportError(error: unknown) {
  if (error instanceof ReportFileDeliveryError)
    return error.fileType === "Excel" ?
      "وصل ملخص التقرير، لكن تعذر تجهيز أو إرسال Excel؛ لم نرسل PDF. حاول لاحقًا أو تواصل مع الإدارة." :
      "وصل ملخص التقرير وExcel، لكن تعذر تجهيز أو إرسال PDF. تفاصيل جميع العملاء موجودة في Excel.";
  const message = error instanceof Error ? error.message : "";
  if (message.startsWith("صيغة الحضور غير صحيحة.") || message === "اختر يومًا صحيحًا مضى أو اليوم من السنة الحالية.") return message;
  if (message.includes("اختر شهرًا صحيحًا") || message.includes("اختر سنة صحيحة") ||
      message.includes("اختر شهرين مختلفين")) return `${message} أرسل «مساعدة» لأمثلة الأوامر.`;
  if (message.includes("لا توجد مبيعات") || message.includes("لا توجد بيانات ربحية"))
    return `${message} جرّب فترة أخرى أو تواصل مع الإدارة.`;
  if (message.includes("لا يطابق") || message.includes("لا تطابق") || message.includes("غير مكتمل") ||
      message.includes("لا تغطي الفترة") || message.includes("دليل العملاء غير متاح") ||
      message.includes("غير موجود في دليل العملاء") || message.includes("مجموعة عميل غير محددة") ||
      message.includes("قيمة شهرية ناقصة"))
    return "أوقفنا التقرير لأن البيانات أو الإجماليات تحتاج مراجعة. تواصل مع الإدارة قبل الاعتماد عليه.";
  if (message.includes("يلزم إعداد ربط ERPNext"))
    return "اتصال بيانات هذا الفرع غير مهيأ حاليًا. تواصل مع الإدارة.";
  if (message.includes("تعذر الوصول إلى ERPNext") || message.includes("تعذر تشغيل التقرير") ||
      message.includes("رفض ERPNext"))
    return "مصدر بيانات ERPNext غير متاح حاليًا لهذا التقرير. حاول لاحقًا أو تواصل مع الإدارة.";
  return "تعذر إعداد التقرير حاليًا. حاول لاحقًا أو تواصل مع الإدارة؛ سُجل سبب الخطأ للمراجعة.";
}
