import { createHash } from "node:crypto";
import type { createAdminClient } from "./supabase/admin";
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
const management = [
  ["1", "أداء الشهر", "month", "sales_center"],
  ["2", "أداء الأسبوع", "week", "sales_center"],
  ["3", "الوضع المالي", "finance", "finance"],
  ["4", "مجمل الربح", "gross", "customer_group_profit"],
  ["5", "مقارنة الفروع", "branches", "sales_center"],
  ["6", "مندوبين الشهر", "reps", "reps_center"],
  ["7", "كل التقارير", "all", ""],
  ["8", "شن يحتاج متابعة", "attention", ""],
  ["9", "آخر 6 شهور", "six", "sales_center"],
];
function available(keys: Set<string>, key: string) {
  if (key === "finance")
    return [
      "sales_center",
      "receivables",
      "stock",
      "customer_group_profit",
      "customer_group_collections",
      "branch_manager",
    ].some((k) => keys.has(k));
  return !key || keys.has(key);
}
export function ownerMenu(keys: Set<string>, owner = false) {
  const entries = (owner ? management : actions).filter(([, , , key]) => available(keys, key));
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

// Stable actions, independent of the numbering of the currently open menu.
const quickReplies = [
  ["sales", "💰 المبيعات", "المبيعات", "sales_center"],
  ["receipts", "💵 التحصيل", "التحصيل", "sales_center"],
  ["more", "📋 المزيد", "المزيد", ""],
  ["debt", "📒 الديون", "الديون", "receivables"],
  ["profit", "📈 الأرباح", "الأرباح", "customer_group_profit"],
  ["team", "🏢 الفروع والمندوبين", "الفروع والمندوبين", ""],
  ["branches", "🏢 الفروع", "الفروع", "sales_center"],
  ["reps", "🏆 المندوبين", "المندوبين", "reps_center"],
  ["home", "🏠 الرئيسية", "00", ""],
] as const;

const buttonId = (key: string) => "qararah.owner.v1." + key;
const healthReplies = [
  ["quick", "🔄 إعادة الفحص", "فحص الفروع"],
  ["full", "🔍 فحص شامل", "فحص شامل"],
  ["activity", "📅 آخر حركة", "آخر حركة"],
  ["details", "📋 التفاصيل", "تفاصيل الاتصال"],
] as const;
export function isHealthButton(command: string) {
  return healthReplies.some((item) => item[2] === command);
}
export function healthButtons(admin: boolean, details: boolean) {
  const buttons = healthReplies
    .filter(([key]) => key !== (admin && !details ? "activity" : "details"))
    .map(([key, text]) => ({ id: "qararah.health." + key, text }));
  return { body: "اختار الفحص · 00 للرئيسية", buttons };
}
export function ownerButtonCommand(id: unknown, phone = "", accountId?: string) {
  if (pilotPhone(phone, accountId) && typeof id === "string") {
    const row = /^qararah\.pilot\.row(10|[1-9])\.([a-f0-9]{32})$/.exec(id);
    if (row) return "اختيار القائمة " + row[1] + " #" + row[2];
    const current =
      /^qararah\.pilot\.(pick[1-9]\d?|movement|warehouses|prices|balance|salesMore|salesBack|download|details|cardPdf|pdf|excel)\.([a-f0-9]{32})$/.exec(
        id,
      );
    if (current) {
      const command = current[1].startsWith("pick")
        ? "صنف " + current[1].slice(4)
        : pilotOptions.find(([key]) => key === current[1])?.[2];
      return command ? command + " #" + current[2] : undefined;
    }
    const option = pilotOptions.find(([key]) => "qararah.pilot." + key === id);
    if (option) return option[2];
  }
  return (
    healthReplies.find(([key]) => "qararah.health." + key === id)?.[2] ??
    quickReplies.find(([key]) => buttonId(key) === id)?.[2] ??
    managementReplies.find(([key]) => "qararah.owner.v2." + key === id)?.[2]
  );
}

export function ownerButtons(keys: Set<string>, page: string) {
  const start = page === "more" ? 3 : page === "team" ? 6 : 0;
  const buttons = quickReplies
    .slice(start, start + 3)
    .filter(([, , , permission]) => !permission || keys.has(permission))
    .map(([key, text]) => ({ id: buttonId(key), text }));
  return { body: "اضغط على التقرير اللي تبيه", buttons };
}

export function cloudButtonPayload(menu: { body: string; buttons: { id: string; text: string }[] }) {
  return {
    type: "button",
    body: { text: menu.body },
    action: { buttons: menu.buttons.map(({ id, text }) => ({ type: "reply", reply: { id, title: text } })) },
  };
}

const managementReplies = [
  ["month", "📊 أداء الشركة", "أداء الشركة", "sales_center"],
  ["finance", "💰 الوضع المالي", "الوضع المالي", "finance"],
  ["manage", "📋 المتابعة والإدارة", "المتابعة والإدارة", ""],
  ["week", "📅 الأسبوع", "الأسبوع", "sales_center"],
  ["branches", "🏢 مقارنة الفروع", "مقارنة الفروع", "sales_center"],
  ["periods", "🗓 فترات أخرى", "فترات أخرى", "sales_center"],
  ["six", "📊 آخر 6 شهور", "آخر 6 شهور", "sales_center"],
  ["year", "📈 من أول السنة", "من أول السنة", "sales_center"],
  ["previous", "🗓 فترات سابقة", "فترات سابقة", "sales_center"],
  ["lastWeek", "الأسبوع اللي فات", "الأسبوع اللي فات", "sales_center"],
  ["lastMonth", "الشهر اللي فات", "الشهر اللي فات", "sales_center"],
  ["today", "تفاصيل اليوم", "مبيعات اليوم", "sales_center"],
  ["health", "📡 اتصال الفروع", "فحص الفروع", ""],
  ["attention", "🔎 شن يحتاج متابعة", "شن يحتاج متابعة", ""],
  ["reps", "🏆 المندوبين", "المندوبين", "reps_center"],
  ["gross", "📈 مجمل الربح", "مجمل الربح", "customer_group_profit"],
  ["debt", "📒 الديون", "الديون", "receivables"],
  ["home", "🏠 الرئيسية", "00", ""],
];
const pages: Record<string, string[]> = {
  month: ["week", "branches", "periods"],
  week: ["lastWeek", "month", "home"],
  periods: ["six", "year", "previous"],
  previous: ["lastWeek", "lastMonth", "today"],
  manage: ["attention", "reps", "health"],
  finance: ["gross", "debt", "home"],
};
export function managementButtons(keys: Set<string>, page: string) {
  const buttons = (pages[page] || ["month", "finance", "manage"]).flatMap((key) => {
    const item = managementReplies.find(([id]) => key === id);
    return item && available(keys, item[3]) ? [{ id: "qararah.owner.v2." + key, text: item[1] }] : [];
  });
  return { body: "اختار شن تبي تشوف · 00 للرئيسية", buttons };
}

// Bind each approved registration to both the UUID and normalized phone.
// This selects the menu only. Report grants and owner privileges stay independent.
const approvedPilot = "dacddd4d9f46bb13964f9b7fca9e89aaf47492c1e39089a244f26bd208c0b472";
const ownerRegistration = "f95135d1055e4667847ac40057ebfb10401684ebe6b6149c26664ef37d257fd5";
const managementRegistrations = new Set([
  "8cb2ddb9d87525b777699aa0ed401ba9445f6b24759ccd1f8d046d1aa2c65c36",
  "d5d1271cfd10f588aa5923cd1be5793308c082bed82ff80d2c5502cdcbc7325d",
]);
function registrationHash(phone: string, accountId: string) {
  return createHash("sha256")
    .update("qararah-wa-pilot-v1:" + accountId + ":" + phone)
    .digest("hex");
}
// The customer-alert trial cannot be redirected by the menu override.
export function customerTrialRecipient(phone: string, accountId: string) {
  return registrationHash(phone, accountId) === approvedPilot;
}
export function pilotPhone(phone: string, accountId?: string, ownerMode?: boolean) {
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return false;
  const configured = process.env.WHATSAPP_PILOT_PHONE;
  if (configured !== undefined && !/^\+[1-9]\d{7,14}$/.test(configured)) return false;
  if (!accountId) return ownerMode !== true && configured === phone;
  const registration = registrationHash(phone, accountId);
  if (registration === ownerRegistration) return ownerMode !== false;
  if (ownerMode === true) return false;
  return (
    managementRegistrations.has(registration) ||
    (configured === undefined ? registration === approvedPilot : configured === phone)
  );
}
export async function pilotSenderId(db: ReturnType<typeof createAdminClient>, phone: string) {
  const { data, error } = await db
    .from("whatsapp_report_users")
    .select("id,enabled,branch_id,owner_mode,simplified_reports")
    .eq("phone", phone)
    .maybeSingle();
  if (
    !error &&
    data?.enabled &&
    data.branch_id === "holding" &&
    (data.owner_mode === true || (data.owner_mode === false && data.simplified_reports === true)) &&
    pilotPhone(phone, data.id, data.owner_mode)
  )
    return data.id as string;
  return undefined;
}
export const pilotOptions = [
  ["sales", "📊 المبيعات", "قسم المبيعات", "sales_center"],
  ["finance", "💰 المالية", "المالية", "finance"],
  ["stock", "📦 المخزون", "بحث المخزون", "stock"],
  ["month", "📅 مبيعات الشهر", "مبيعات الشهر", "sales_center"],
  ["lastMonth", "📆 الشهر السابق", "الشهر السابق", "sales_center"],
  ["week", "📅 مبيعات الأسبوع", "مبيعات الأسبوع", "sales_center"],
  ["branches", "🏢 مقارنة الفروع", "مقارنة الفروع", "sales_center"],
  ["receipts", "💵 تحصيل الشهر", "تحصيل الشهر", "customer_group_collections"],
  ["debts", "📒 مديونيات الشهر", "مديونيات الشهر", "customer_group_collections"],
  ["profit", "📈 أرباح الشهر", "أرباح الشهر", "customer_group_profit"],
  ["movement", "📈 حركة الصنف", "حركة الصنف", "stock"],
  ["warehouses", "🏢 المخازن", "مخازن الصنف", "stock"],
  ["prices", "💵 الأسعار", "أسعار الصنف", "stock"],
  ["reps", "🏆 المندوبين", "المندوبين", "reps_center"],
  ["salesMore", "📋 المزيد", "المزيد من خيارات المبيعات", "sales_center"],
  ["salesBack", "🔙 رجوع", "رجوع لخيارات المبيعات", "sales_center"],
  ["download", "📥 تحميل", "تحميل المبيعات", "sales_center"],
  ["pdf", "📄 PDF", "ملف المبيعات PDF", "sales_center"],
  ["excel", "📊 Excel", "ملف المبيعات Excel", "sales_center"],
  ["home", "🏠 الرئيسية", "00", ""],
  ["more", "📋 المزيد", "كل التقارير", ""],
  ["health", "📡 فحص الفروع", "فحص الفروع", ""],
  ["balance", "📦 الرصيد", "رصيد الصنف", "stock"],
  ["details", "📄 التفاصيل", "تفاصيل الصورة", ""],
  ["cardPdf", "📥 PDF", "تحميل الصورة pdf", ""],
  ["sixSales", "📊 مبيعات آخر 6 شهور", "مبيعات الصنف ستة شهور", "stock"],
  ["lastSale", "🕐 آخر عملية بيع", "آخر بيع للصنف", "stock"],
  ["results", "↩ نتائج البحث", "نتائج البحث", "stock"],
  ["next", "التالي", "الصفحة التالية", "stock"],
  ["prev", "السابق", "الصفحة السابقة", "stock"],
  ["overdue", "📒 المتأخرات", "ديون العملاء", "receivables"],
] as const;

export type PilotList = {
  body: string;
  buttonText: string;
  sections: { title: string; rows: { id: string; title: string; description?: string }[] }[];
};
export function cloudListPayload(menu: PilotList) {
  return {
    type: "list" as const,
    body: { text: menu.body },
    action: { button: menu.buttonText, sections: menu.sections },
  };
}
