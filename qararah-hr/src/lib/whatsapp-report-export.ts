export type ReportCell = string | number | null;
export type ReportAudit = {
  sourceReport: string;
  method: string;
  checks: { period: string; sourceTotal: number | null; calculatedTotal: number;
    difference: number | null; currency: string }[];
  notes: string[];
};
export type ReportExport = {
  key: string;
  branchId: string;
  title: string;
  branch: string;
  period: string;
  source: string;
  updatedAt: string;
  summary: string[];
  debts?: {
    invoiceCount?: number | null; receiptCount?: number | null;
    lastPayment: string | null; lastPurchase: string | null; days: number | null;
    openingCredit: number; closingCredit: number; paid: number; returned: number;
    other: number; continuity: number; difference: number | null;
  }[];
  chart?: { label: string; value: number }[];
  formats?: ("excel" | "pdf")[];
  excelDecimalAmounts?: boolean;
  retryPermissions?: string[];
  columns: string[];
  rows: ReportCell[][];
  sections?: { title: string; columns: string[]; rows: ReportCell[][];
    pdfRows?: ReportCell[][]; pdfNote?: string }[];
  notes?: string[];
  audit?: ReportAudit;
};

export function reportFileBase(report: ReportExport) {
  const branch = report.branchId.replace(/[^a-z0-9_]/g, "");
  const key = report.key.replace(/[^a-z0-9_]/g, "");
  const date = /^\d{4}-\d{2}-\d{2}/.exec(report.updatedAt)?.[0] || "report";
  return `qararah-${key}-${branch}-${date}`;
}

export const wholeReportNumber = (value: number) => {
  const result = Math.trunc(value);
  return Object.is(result, -0) ? 0 : result;
};
export const formatWhatsAppNumber = (value: number) =>
  new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 0 }).format(wholeReportNumber(value));

export const formatAuditDifference = (value: number) =>
  value !== 0 && wholeReportNumber(value) === 0 ? "فرق أقل من 1" : wholeReportNumber(value);
