export const normalizePhone = (value: string) => {
  const digits = value.replace(/\D/g, "");
  return /^\d{8,15}$/.test(digits) && !digits.startsWith("0") ? `+${digits}` : "";
};
export const normalizeCommand = (value: string) => value.normalize("NFKC").replace(/[\u064B-\u065F\u0670]/g, "")
  .replace(/\s+/g, " ").trim();
export const isRetryPdfCommand = (value: string) => /^(?:إعادة|اعادة) pdf$/i.test(normalizeCommand(value));
export const isHelpCommand = (value: string) => ["مساعدة", "قائمة"].includes(normalizeCommand(value));

export function parseAttendanceCommand(phrase: string, today: string) {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  const normalized = normalizeCommand(phrase).replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10));
  if (normalized === "حضور اليوم" || normalized === "0") return today;
  const match = /^0 (\d{1,2})(?: (\d{1,2}))?$/.exec(normalized);
  if (!match) throw new Error("صيغة الحضور غير صحيحة. أرسل 0 لليوم، أو 0 16 ليوم 16، أو 0 16 9 ليوم 16 سبتمبر.");
  const month = match[2] || today.slice(5, 7);
  const date = `${today.slice(0, 4)}-${month.padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  const parsed = new Date(`${date}T12:00:00Z`);
  if (!Number(match[1]) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date || date > today)
    throw new Error("اختر يومًا صحيحًا مضى أو اليوم من السنة الحالية.");
  return date;
}

export function parseAttendanceRequest(phrase: string, today: string) {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  const value = normalizeCommand(phrase).replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10));
  if (value === "0 خيارات") return { menu: true as const, date: today, branchName: null };
  if (!value.startsWith("0 فرع ")) return { menu: false as const, date: parseAttendanceCommand(value, today), branchName: null };
  const parts = value.slice("0 فرع ".length).trim().split(" ");
  const dates: string[] = [];
  while (parts.length && /^\d{1,2}$/.test(parts.at(-1) || "")) dates.unshift(parts.pop()!);
  const branchName = parts.join(" ").trim();
  if (!branchName || dates.length > 2) throw new Error("صيغة الحضور غير صحيحة. أرسل 0 خيارات لعرض الفروع وأمثلة التاريخ.");
  return { menu: false as const, date: parseAttendanceCommand(["0", ...dates].join(" "), today), branchName };
}

export function splitWhatsAppText(text: string, limit = 3500) {
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > limit) {
    const lineBreak = remaining.lastIndexOf("\n", limit);
    const boundary = lineBreak > 0 ? lineBreak : limit;
    chunks.push(remaining.slice(0, boundary));
    remaining = remaining.slice(boundary).replace(/^\n/, "");
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export const reportBranches = [
  { id: "sabaa", name: "السبعة" }, { id: "enbaak", name: "انباك" },
  { id: "gr", name: "الحامية" }, { id: "tameer", name: "التعمير" },
  { id: "ain_zara", name: "عين زارا" }, { id: "wadi_al_rabee", name: "وادي الربيع" },
  { id: "holding", name: "قرارة القابضة" },
] as const;
function findReportBranch(value: string) {
  const normalized = normalizeCommand(value).replace(/[أإآ]/g, "ا").toLowerCase();
  const aliases: Record<string, string> = { "الرئيسي": "holding", "القابضة": "holding", "قرارة القابضة": "holding",
    "الجي ار": "gr", "جي ار": "gr", "gr": "gr", "الحامية": "gr", "النباك": "enbaak",
    "عين زارة": "ain_zara", "السبعه": "sabaa" };
  const id = aliases[normalized];
  return reportBranches.find(branch => branch.id === id || normalizeCommand(branch.name).replace(/[أإآ]/g, "ا").toLowerCase() === normalized) || null;
}
export const reportTypes = [
  { number: "0", key: "attendance_today", label: "حضور اليوم والتأخير والغياب", phrase: "حضور اليوم" },
  { number: "1", key: "stock", label: "المخزون", phrase: "مخزون" },
  { number: "2", key: "receivables", label: "المديونية وأعلى 20 مدينًا", phrase: "مديونية" },
  { number: "3", key: "branch_manager", label: "تقرير مدير الفرع", phrase: "تقرير" },
  { number: "4", key: "sales_today", label: "مبيعات اليوم", phrase: "مبيعات اليوم" },
  { number: "5", key: "sales_month", label: "مبيعات الشهر ومقارنتها", phrase: "مبيعات الشهر" },
  { number: "6", key: "stagnant_stock", label: "الأصناف الراكدة خلال 6 أشهر", phrase: "أصناف راكدة" },
  { number: "7", key: "branch_comparison", label: "مقارنة الفروع للإدارة العامة", phrase: "مقارنة الفروع" },
  { number: "8", key: "customer_group_sales", label: "تحليل المبيعات حسب مجموعة العميل", phrase: "تحليل مبيعات مجموعات العملاء" },
  { number: "9", key: "customer_group_profit", label: "تحليل الربحية حسب مجموعة العميل", phrase: "تحليل ربحية مجموعات العملاء" },
  { number: "10", key: "customer_group_collections", label: "مبيعات وتحصيل ومديونية مجموعات العملاء", phrase: "تحصيل مجموعات العملاء" },
] as const;
type ReportCommand = { phrase: string; branch_id: string; report_key: string; enabled: boolean };
type ReportUser = { enabled: boolean; branch_id: string; allowed_commands: string[] };

// Presentation only. Report access still depends on canRunCommand for each branch.
export function usesSimplifiedReports(user: {
  enabled: boolean; branch_id: string; owner_mode?: boolean; simplified_reports?: boolean;
}) {
  return user.enabled === true && user.branch_id === "holding" &&
    (user.owner_mode === true || user.simplified_reports === true);
}

export function canonicalReportPhrase(reportKey: string, branchId: string) {
  const report = reportTypes.find(item => item.key === reportKey);
  const branch = reportBranches.find(item => item.id === branchId);
  return report && branch ? ["branch_comparison", "attendance_today"].includes(report.key) ? report.phrase :
    `${report.phrase} ${branch.name}` : "";
}

export function parseCustomerGroupCommand(phrase: string) {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  const normalized = normalizeCommand(phrase).replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10))
    .replace(/^(8|9|10)-(\d{4})$/, "$1 $2");
  const match = /^(8|9|10)(?:\s+(.+))?$/.exec(normalized);
  if (!match) return null;
  const parts = match[2]?.split(" ") || [];
  const year = /^\d{4}$/.test(parts.at(-1) || "") ? Number(parts.pop()) : null;
  let month: number | null = null;
  let months: number[] | null = null;
  const manyIndex = parts.indexOf("شهور");
  if (manyIndex >= 0) {
    if (match[1] === "10") return null;
    const tokens = parts.splice(manyIndex);
    const values = tokens.slice(1);
    if (values.length < 2 || values.length > 12 || values.some(value => !/^\d{1,2}$/.test(value))) return null;
    months = values.map(Number);
    if (new Set(months).size !== months.length) return null;
  } else {
    month = /^\d{1,2}$/.test(parts.at(-1) || "") ? Number(parts.pop()) : null;
    if (month !== null && parts.at(-1) === "شهر") parts.pop();
  }
  if (parts.includes("شهر") || parts.includes("شهور")) return null;
  const branchText = parts.join(" ");
  const branch = branchText ? findReportBranch(branchText) : null;
  if (branchText && !branch) return null;
  return { number: match[1], branchId: branch?.id || null, year, month, months };
}

export function branchlessReportRequest(phrase: string) {
  const digits = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
  const text = normalizeCommand(phrase).replace(/[٠-٩۰-۹]/g, digit => String(digits.indexOf(digit) % 10));
  const bare = /^(?:[1-9]|10)$/.exec(text);
  if (bare) return reportTypes.find(report => report.number === text) || null;
  const group = parseCustomerGroupCommand(text);
  return group && !group.branchId ? reportTypes.find(report => report.number === group.number) || null : null;
}

export function branchComparisonScope(phrase: string) {
  const match = /^7\s+(.+)$/.exec(normalizeCommand(phrase));
  return match ? findReportBranch(match[1]) : null;
}

export function numericReportCommand(user: ReportUser | null, phrase: string, commands: ReportCommand[]) {
  if (!user?.enabled) return null;
  if (/^[0٠۰](?:\s|$)/.test(normalizeCommand(phrase))) {
    if (user.branch_id !== "holding") return null;
    return commands.find(item => item.report_key === "attendance_today" && item.branch_id === "holding" &&
      normalizeCommand(item.phrase) === "حضور اليوم") || null;
  }
  const groupRequest = parseCustomerGroupCommand(phrase);
  if (groupRequest) {
    const report = reportTypes.find(item => item.number === groupRequest.number);
    const branchId = groupRequest.branchId || (user.branch_id === "holding" ? null : user.branch_id);
    if (!report || !branchId) return null;
    return commands.find(item => item.report_key === report.key && item.branch_id === branchId &&
      normalizeCommand(item.phrase) === normalizeCommand(canonicalReportPhrase(report.key, branchId))) || null;
  }
  const match = /^([1-7])(?:\s+(.+))?$/.exec(normalizeCommand(phrase));
  if (!match) return null;
  const report = reportTypes.find(item => item.number === match[1]);
  if (report?.key === "branch_comparison") {
    if (user.branch_id !== "holding" || (match[2] && !findReportBranch(match[2]))) return null;
    return commands.find(item => item.report_key === report.key && item.branch_id === "holding" &&
      normalizeCommand(item.phrase) === report.phrase) || null;
  }
  const branchText = match[2]?.trim();
  const branch = branchText ? findReportBranch(branchText) :
    reportBranches.find(item => item.id === user.branch_id && item.id !== "holding");
  if (!report || !branch) return null;
  return commands.find(item => item.report_key === report.key && item.branch_id === branch.id &&
    normalizeCommand(item.phrase) === normalizeCommand(canonicalReportPhrase(report.key, branch.id))) || null;
}

export const isNumericReportCommand = (phrase: string) => /^[0٠۰](?:\s|$)/.test(normalizeCommand(phrase)) || /^(?:[1-9]|10|١٠|۱۰)(?:\s+.+)?$/.test(normalizeCommand(phrase)) ||
  /^(?:8|9|10)-\d{4}$/.test(normalizeCommand(phrase));
export function reportAlias(phrase: string) {
  const match = /^(المخزون|مخزون|المديونية|مديونية|التقرير|تقرير)(?:\s+(.+))?$/.exec(normalizeCommand(phrase));
  if (!match) return null;
  const reportKey = match[1].includes("مخزون") ? "stock" : match[1].includes("مديونية") ? "receivables" : "branch_manager";
  const branch = match[2] ? findReportBranch(match[2]) : null;
  if (match[2] && !branch) return null;
  return { reportKey, branchId: branch?.id || null };
}
export function topDebtRequest(phrase: string) {
  const value = normalizeCommand(phrase).replace(/[أإآ]/g, "ا").replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15));
  const match = /^(?:اعلى|اعلي|اكبر) 20 (?:مديوني[ةه]|ديون)(?: (?:فرع )?(.+))?$/.exec(value);
  if (!match) return null;
  return { branch: match[1] ? findReportBranch(match[1])?.id ?? "" : null };
}
export const isReportAlias = (phrase: string) => Boolean(topDebtRequest(phrase) || reportAlias(phrase));
export function needsBranchSelection(user: ReportUser | null, phrase: string) {
  if (!user?.enabled || user.branch_id !== "holding") return false;
  const normalized = normalizeCommand(phrase);
  const alias = reportAlias(normalized);
  const groupRequest = parseCustomerGroupCommand(normalized);
  return /^[1-6]$/.test(normalized) || Boolean(groupRequest && !groupRequest.branchId) ||
    Boolean(alias && !alias.branchId);
}
export function resolveReportCommand(user: ReportUser | null, phrase: string, commands: ReportCommand[]) {
  const top = topDebtRequest(phrase);
  if (top) {
    const branch = top.branch ?? user?.branch_id;
    if (!branch || branch === "holding") return null;
    return commands.find(item => item.report_key === "customer_group_collections" &&
      item.branch_id === branch && canRunCommand(user, item)) ?? null;
  }
  const direct = numericReportCommand(user, phrase, commands) ||
    commands.find(item => normalizeCommand(item.phrase) === normalizeCommand(phrase));
  if (direct) return direct;
  const alias = reportAlias(phrase);
  if (!alias || !user?.enabled) return null;
  const branchId = alias.branchId || (user.branch_id === "holding" ? null : user.branch_id);
  if (!branchId) return null;
  return commands.find(item => item.report_key === alias.reportKey && item.branch_id === branchId &&
    normalizeCommand(item.phrase) === normalizeCommand(canonicalReportPhrase(alias.reportKey, branchId))) || null;
}

export function helpMenu(user: ReportUser, commands: ReportCommand[]) {
  const lines: string[] = [];
  const year = new Intl.DateTimeFormat("en", { timeZone: "Africa/Tripoli", year: "numeric" }).format(new Date());
  const month = new Intl.DateTimeFormat("en", { timeZone: "Africa/Tripoli", month: "numeric" }).format(new Date());
  const branches = user.branch_id === "holding" ? reportBranches : reportBranches.filter(item => item.id === user.branch_id);
  for (const branch of branches) {
    const entries = reportTypes.filter(report => report.key !== "branch_comparison" && report.key !== "attendance_today" && commands.some(command =>
      command.report_key === report.key && command.branch_id === branch.id && canRunCommand(user, command)));
    if (!entries.length) continue;
    if (user.branch_id === "holding") lines.push(`📍 ${branch.name}: ${entries.map(entry => `${entry.number} ${branch.name} (${entry.label})`).join("، ")}`);
    else lines.push(...entries.map(entry => `${entry.number}. ${entry.label}`));
  }
  if (user.branch_id === "holding" && commands.some(command => command.report_key === "attendance_today" && canRunCommand(user, command)))
    lines.unshift("0. حضور اليوم لكل الفروع؛ 0 خيارات لاختيار الفرع والتاريخ، أو 0 16 9 ليوم 16 سبتمبر");
  if (user.branch_id === "holding" && commands.some(command => command.report_key === "branch_comparison" && canRunCommand(user, command)))
    lines.push("7. مقارنة الفروع");
  if (lines.length && ["customer_group_sales", "customer_group_profit"].some(key =>
    commands.some(command => command.report_key === key && canRunCommand(user, command)))) {
    const compare = Number(month) > 1 ? ` لمقارنة أشهر: 8 شهور 1 ${month}.` : "";
    lines.push(user.branch_id === "holding" ?
      `لشهر: 8 السبعة ${month}. للسنة: 8 السبعة ${year}.${Number(month) > 1 ? ` للمقارنة: 8 السبعة شهور 1 ${month}.` : ""} (حسب صلاحياتك).` :
      `لشهر: 8 ${month} أو 9 شهر ${month}. للسنة: 8 ${year} أو 9-${year}.${compare} (حسب صلاحياتك).`);
  }
  if (commands.some(command => command.report_key === "customer_group_collections" && canRunCommand(user, command)))
    lines.push(user.branch_id === "holding" ? `للتحصيل: 10 السبعة للشهر الحالي، 10 السبعة شهر ${month} أو 10 السبعة ${year}.` : `للتحصيل: 10 للشهر الحالي، 10 شهر ${month} أو 10 ${year}.`);
  const authorized = reportBranches.filter(b => b.id !== "holding" &&
    commands.some(c => c.branch_id === b.id && c.report_key === "customer_group_collections" && canRunCommand(user, c)));
  if (authorized.length) lines.push("صورة وPDF وملخص · أعلى 20 مديونية " + authorized[0].name);
  return lines.length ? `الأوامر المتاحة لك:\n${lines.join("\n")}\n\nأرسل رقم التقرير ثم اختر الفرع من القائمة، أو اكتب الرقم واسم الفرع مباشرة. في اتصال QR، لإعادة ملف فشل إرساله: إعادة PDF.` :
    "لا توجد تقارير مفعّلة لهذا الرقم حاليًا.";
}

export function topDebtorsByCurrency<T extends { currency: string; balance: number }>(rows: T[], limit = 20) {
  const groups = new Map<string, { total: number; count: number; top: T[] }>();
  for (const row of rows) {
    if (!Number.isFinite(row.balance) || row.balance <= 0) continue;
    const currency = row.currency || "عملة غير محددة";
    const group = groups.get(currency) || { total: 0, count: 0, top: [] };
    group.total += row.balance;
    group.count += 1;
    group.top.push(row);
    groups.set(currency, group);
  }
  for (const group of groups.values()) group.top = group.top.sort((a, b) => b.balance - a.balance).slice(0, limit);
  return groups;
}

export function canRunCommand(user: ReportUser | null,
  command: { phrase: string; branch_id: string; enabled: boolean; report_key?: string } | null) {
  return Boolean(user?.enabled && command?.enabled && user.allowed_commands.includes(command.phrase) &&
    (!["branch_comparison", "attendance_today"].includes(command.report_key || "") || (user.branch_id === "holding" && command.branch_id === "holding")) &&
    (user.branch_id === "holding" || user.branch_id === command.branch_id));
}

export function allowedReportCommands(user: ReportUser | null,
  commands: { phrase: string; branch_id: string; report_key: string; enabled: boolean }[]) {
  const preferred = new Map<string, string>();
  for (const command of commands) {
    if (!canRunCommand(user, command)) continue;
    const key = `${command.report_key}:${command.branch_id}`;
    const previous = preferred.get(key);
    if (!previous || command.phrase.length < previous.length) preferred.set(key, command.phrase);
  }
  return [...preferred.values()];
}
