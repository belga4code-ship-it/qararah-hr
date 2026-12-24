import "server-only";
import { fetchCustomerGroupCollections } from "./erpnext-group-collections";
import { reportBranches } from "./whatsapp-report-policy";
import { formatWeeklyBranch, previousWeeks } from "./whatsapp-weekly-policy";

// Both periods are requested independently: a missing ERPNext report is never treated as zero.
export async function buildWeeklyBranchReport(branchId: string, saturday: string) {
  const branch = reportBranches.find(item => item.id === branchId);
  if (!branch) throw new Error("الفرع غير معروف.");
  const dates = previousWeeks(saturday);
  const load = (period: { from: string; to: string }) => fetchCustomerGroupCollections(branchId,
    Number(period.from.slice(0, 4)), null, { from: period.from, asOf: period.to });
  const [current, previous] = await Promise.allSettled([load(dates.current), load(dates.previous)]);
  return formatWeeklyBranch(branch.name, dates, current.status === "fulfilled" ? current.value : null,
    previous.status === "fulfilled" ? previous.value : null);
}
