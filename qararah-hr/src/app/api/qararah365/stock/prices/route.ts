import { qararahStockReader } from "@/lib/qararah-report-access";
import { branchConnections } from "@/lib/erpnext-sales";
import { stockRequest } from "@/lib/erpnext-stock";
import { invoicePrices, priceRequest } from "@/lib/stock-invoice-prices";

export async function GET(request: Request) {
  if (!await qararahStockReader()) return Response.json({ error: "غير مصرح." }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const input = priceRequest(params);
  if (!input) return Response.json({ error: "راجع تاريخ التقرير وأكواد الأصناف." }, { status: 400 });
  const branch = (await branchConnections()).find(b => b.id === params.get("branch"));
  if (!branch?.company || !branch.key || !branch.secret)
    return Response.json({ error: "اتصال الفرع غير مهيأ." }, { status: 400 });
  const until = Date.now() + 30000;
  const prices = await invoicePrices(branch.company, input.to, input.codes, (path, query) => {
    const remaining = until - Date.now();
    if (request.signal.aborted || remaining <= 0) throw Error("Stopped");
    return stockRequest(branch, path, query, remaining);
  });
  return Response.json(prices, { headers: { "Cache-Control": "private, no-store" } });
}
