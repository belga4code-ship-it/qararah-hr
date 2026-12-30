import type { ErpConnection } from "./erpnext-sales";
export type DebtReader = (url: URL, init: RequestInit) => Promise<Response>;

export function debtReader(c: ErpConnection, day: string): DebtReader {
  const base = new URL(c.url);
  const deny = (): never => { throw Error("Outside manager debt read scope"); };
  if (base.protocol !== "https:" || !base.hostname.endsWith(".garrara.ly") || base.port ||
      base.username || base.password || !c.company || !/^\d{4}-\d{2}-\d{2}$/.test(day)) deny();
  const company = c.company;
  const common = [["company","=",company],["docstatus","=",1]];
  const until = ["posting_date","<=",day];
  const json = JSON.stringify;
  return async (url, init) => {
    if (url.origin !== base.origin || url.username || url.password || url.hash ||
        (init.method ?? "GET") !== "GET" || init.body != null) deny();
    const params = url.searchParams;
    const offset = params.get("limit_start") ?? "";
    const page = { limit_page_length: "500", limit_start: offset };
    let expected: Record<string,string>;
    switch (url.pathname) {
      case "/api/resource/Company/" + encodeURIComponent(company):
        expected = { fields: json(["default_currency"]) }; break;
      case "/api/method/frappe.desk.query_report.run":
        expected = { report_name: "Garrara Customer Ledger Summary", ignore_prepared_report: "1",
          filters: json({company, from_date: day.slice(0,4)+"-01-01", to_date:day}) }; break;
      case "/api/resource/Customer":
        expected = {...page, fields:json(["name","customer_group"]), order_by:"name asc"}; break;
      case "/api/resource/Sales%20Invoice":
        expected = {...page, fields:json(["name","customer","posting_date","base_grand_total"]),
          filters:json([...common,until,["is_return","=",0]]),
          order_by:"posting_date desc, posting_time desc, creation desc, name desc"}; break;
      case "/api/resource/Payment%20Entry":
        expected = {...page, fields:json(["name","party","posting_date","paid_amount","paid_from_account_currency"]),
          filters:json([...common,["party_type","=","Customer"],["payment_type","=","Receive"],until,["paid_from_account_currency","=","LYD"]]),
          order_by:"posting_date desc, creation desc, name desc"}; break;
      default: return deny();
    }
    if (("limit_start" in expected && !/^\d{1,6}$/.test(offset)) ||
        params.size !== Object.keys(expected).length ||
        Object.entries(expected).some(([k,v]) => params.get(k) !== v)) deny();
    return fetch(url, {method:"GET", headers:{Authorization:"token "+c.key+":"+c.secret},
      signal:init.signal, redirect:"error", cache:"no-store"});
  };
}
