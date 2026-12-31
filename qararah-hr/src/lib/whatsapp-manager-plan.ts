import { debtDisplay, headers, type DetailResult } from "./command-details";
import type { ReportExport, ReportCell } from "./whatsapp-report-export";
import { customerLabel } from "./whatsapp-top-debts";

export const plan = [
  ["gr", "الجي آر الحامية", "gr", 420],
  ["sabaa", "السبعة", "sabaa", 435],
  ["ain_zara", "عين زارة", "ain_zara", 450],
  ["enbaak", "انباك", "enbaak", 465],
  ["wadi_al_rabee", "وادي الربيع", "wadi_al_rabee", 480],
  ["misrata_cut", "مصنع القص GRF", "gr", 495],
  ["misrata_cut_new", "مصنع القص الجديد GRW", "gr", 510],
  ["tameer", "التعمير", "tameer", 525],
  ["combined", "جميع الفروع والمصنعين دون القابضة", "tameer", 570],
] as const;
export type Slot = (typeof plan)[number];
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Tripoli",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function localPlan(now: Date) {
  const f = Object.fromEntries(clock.formatToParts(now).map((p) => [p.type, p.value]));
  const minutes = Number(f.hour) * 60 + Number(f.minute);
  const day = [f.year, f.month, f.day].join("-");
  // One approved catch-up. Database leases enforce order and spacing across restarts.
  const recovery = day === "2026-12-31" && minutes >= 720 && minutes < 1320;
  return {
    day,
    due: plan.filter((s) => recovery || (minutes >= s[3] && minutes < 720)).map((s) => s[0]),
  };
}
export type Snapshot = { unit: string; day: string; total: number; rows: ReportCell[][]; warnings: string[] };
const rank = (a: ReportCell[], b: ReportCell[]) => Number(b[6]) - Number(a[6]);
export function snapshot(slot: Slot, day: string, data: DetailResult): Snapshot {
  if (slot[0] === "combined" || data.currency !== "LYD" || !Number.isFinite(data.total))
    throw Error("Invalid branch");
  const rows = data.rows
    .filter((r) => Math.round(r.value * 1000) >= 10_000_000)
    .sort((a, b) => b.value - a.value)
    .slice(0, 100)
    .map(({ cells }, i) => [slot[1], customerLabel(String(cells[0] ?? ""), i), ...cells.slice(1)]);
  return { unit: slot[0], day, total: data.total, rows, warnings: data.warnings };
}
export function combined(day: string, parts: Snapshot[]): Snapshot {
  const units = plan.slice(0, -1);
  if (parts.length !== units.length || units.some(([id]) => !parts.some((p) => p.day === day && p.unit === id)))
    throw Error("Incomplete daily coverage");
  return {
    unit: "combined",
    day,
    total: parts.reduce((n, p) => n + p.total, 0),
    rows: parts
      .flatMap((p) => p.rows)
      .sort(rank)
      .slice(0, 100),
    warnings: units
      .filter(([id]) => parts.find((p) => p.unit === id)?.warnings.length)
      .map(([, name]) => "بعض التفاصيل غير متاحة في " + name),
  };
}
export function managerReport(slot: Slot, s: Snapshot, name: string) {
  if (slot[0] !== s.unit || s.rows.length > 100 || s.rows.some((r) => r.length !== 13))
    throw Error("Invalid snapshot");
  const all = slot[0] === "combined";
  const period = s.day.slice(0, 4) + "-01-01 — " + s.day;
  const total = "إجمالي المديونية الفعلية " + debtDisplay(s.total) + " د.ل";
  const filter = "الحد الأدنى 10,000 LYD";
  const pdf: ReportExport = {
    key: "actual_debt",
    branchId: s.unit,
    branch: slot[1],
    title: "مديونية الزبائن الفعلية · " + slot[1],
    period,
    source: "ERPNext",
    updatedAt: s.day,
    formats: ["pdf"],
    summary: [total + " · " + filter + " · أعلى " + s.rows.length, ...s.warnings],
    columns: ["الفرع", ...headers("debts", "branches")],
    rows: s.rows.map((r) => r.map(debtDisplay)),
  };
  const preview: ReportExport = {
    ...pdf,
    key: "actual_debt_preview",
    summary: [filter],
    rows: pdf.rows.slice(0, 20).map((r) => (all ? [r[0], r[1] + " · " + r[0], ...r.slice(2)] : r)),
  };
  const caption = [
    "صباح الخير أستاذ " + name,
    "📊 " + pdf.title,
    "📅 " + s.day,
    "💰 " + total + " (قبل تطبيق الحد الأدنى)",
    s.rows.length
      ? "أعلى " + preview.rows.length + " من الحسابات بمديونية 10,000 د.ل فأكثر."
      : "لا توجد حسابات بمديونية 10,000 د.ل فأكثر.",
    ...s.warnings,
    s.rows.length
      ? "للتفاصيل حتى 100 حساب أرسل PDF أو «PDF " + (plan.indexOf(slot) + 1) + "» لهذا التقرير اليوم."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return { preview, pdf, caption };
}
