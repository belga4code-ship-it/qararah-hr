import { qararahReportReader } from "@/lib/qararah-report-access";
import { branchConnections, fetchBranchCompanyCurrency, validateSalesFilters } from "@/lib/erpnext-sales";
import { tripoliDate } from "@/lib/qararah-exchange";
import { details, views, type DetailKind, type View } from "@/lib/command-details";
import { loadDetail } from "@/lib/erp-command-details";
export const maxDuration = 240;
export async function GET(request: Request) {
  if (!(await qararahReportReader())) return new Response(null, { status: 403 });
  const q = new URL(request.url).searchParams;
  const branch = q.get("branch") || "",
    kind = q.get("kind") as DetailKind,
    view = (q.get("view") || "branches") as View;
  const today = tripoliDate(),
    from = q.get("from") || "",
    to = q.get("to") || "",
    customer = q.get("customer"),
    id = q.get("invoice") || "";
  try {
    if (
      !branch ||
      (kind === "debts" && from.slice(0, 4) !== to.slice(0, 4)) ||
      (kind === "debts" && customer !== null && from.slice(0, 7) !== to.slice(0, 7)) ||
      (customer !== null &&
        ((kind !== "payments" && kind !== "debts") || !customer.trim() || customer.length > 140)) ||
      !Object.hasOwn(details, kind) ||
      !Object.hasOwn(views, view) ||
      from < "1900-01-01" ||
      to > today ||
      (id && (kind !== "invoices" || id.length > 140 || id === "." || id === ".."))
    )
      throw Error();
    validateSalesFilters({ branch, from, to, group: "Item", measure: "Value" });
  } catch {
    return new Response(null, { status: 400 });
  }
  try {
    const config = (await branchConnections()).find((b) => b.id === branch);
    const currency = await fetchBranchCompanyCurrency(branch);
    if (!config?.company || !config.key || !config.secret || !config.url || !currency) throw Error();
    const data = await loadDetail(
      config,
      kind,
      view,
      { from, to },
      currency,
      AbortSignal.any([request.signal, AbortSignal.timeout(220000)]),
      id,
      customer,
    );
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return new Response(null, { status: 502 });
  }
}
