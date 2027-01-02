import "server-only";
import { branchConnections, type ErpConnection } from "./erpnext-sales";
import { stockRequest } from "./erpnext-stock";
import { branchOptions } from "./whatsapp-branch-dialogue-policy";
import { canRunCommand, normalizePhone } from "./whatsapp-report-policy";

type User = NonNullable<Parameters<typeof canRunCommand>[0]> & { owner_mode?: boolean };
type Command = NonNullable<Parameters<typeof canRunCommand>[1]>;
export type HealthMode = "quick" | "full" | "activity" | "details";
export function healthScope(user: User, commands: Command[]) {
  const result = new Map<string, Set<string>>();
  for (const c of commands) {
    if (!canRunCommand(user, c) || !c.report_key || !branchOptions.some((b) => b.id === c.branch_id))
      continue;
    if (
      ![
        "branch_manager",
        "sales_center",
        "sales_month",
        "sales_today",
        "receivables",
        "stock",
        "customer_group_profit",
        "customer_group_collections",
        "reps_center",
      ].includes(c.report_key)
    )
      continue;
    const keys = result.get(c.branch_id) ?? new Set<string>();
    keys.add(c.report_key);
    result.set(c.branch_id, keys);
  }
  return result;
}
export function healthAdmin(user: User, phone: string) {
  return (
    user.enabled &&
    user.branch_id === "holding" &&
    !!phone &&
    phone === normalizePhone(process.env.WHATSAPP_HEALTH_ADMIN_PHONE || "")
  );
}

export function mayCheck(user: User, phone: string, scope: Map<string, Set<string>>, mode: HealthMode) {
  if (!user.enabled || !scope.size) return false;
  if (healthAdmin(user, phone)) return true;
  if (mode === "details") return false;
  if (user.branch_id === "holding") return user.owner_mode === true;
  return scope.get(user.branch_id)?.has("branch_manager") === true;
}
function httpReason(status: number) {
  const tag = `(HTTP ${status})`;
  if (status < 400) return `إعادة توجيه غير مسموحة ${tag}`;
  if (status === 401) return `رفض المصادقة على API ${tag}`;
  if (status === 403) return `رفض صلاحية قراءة API ${tag}`;
  if (status === 404) return `المورد غير موجود ${tag}`;
  if (status === 408 || status === 504) return `انتهت مهلة الرد ${tag}`;
  if (status === 429) return `طلبات كثيرة ${tag}`;
  if (status === 502 || status === 503) return `خدمة ERPNext غير متاحة ${tag}`;
  if (status >= 500) return `خطأ في خدمة ERPNext ${tag}`;
  return `رفض ERPNext الطلب ${tag}`;
}

function reason(error: unknown): string | undefined {
  // Node fetch wraps network errors in cause, sometimes with one error per address.
  // Only fixed labels and validated status codes may reach WhatsApp or check history.
  const pending = [error];
  const seen = new Set<unknown>();
  for (const item of pending) {
    if (!item || typeof item !== "object" || seen.has(item)) continue;
    seen.add(item);
    const { code, name, message, cause, errors } = item as Partial<AggregateError> & { code?: unknown };
    if (name === "SyntaxError" || message === "invalid") return "استجابة ERPNext غير صالحة";
    const status = typeof message === "string" && /\bHTTP ([345]\d\d)\b/.exec(message);
    if (status) return httpReason(Number(status[1]));
    if (name === "TimeoutError") return "انتهت مهلة الرد";
    if (message === "unexpected redirect" || message === "redirect count exceeded")
      return "إعادة توجيه غير مسموحة";
    if (typeof code === "string") {
      if (code === "ENOTFOUND") return "فشل DNS في العثور على اسم الخادم (ENOTFOUND)";
      if (code === "EAI_AGAIN") return "فشل DNS مؤقت (EAI_AGAIN)";
      if (/^(EAI_FAIL|EAI_NONAME|ENODATA|ESERVFAIL)$/.test(code)) return "فشل DNS";
      if (code === "ECONNREFUSED") return "رفض الخادم الاتصال";
      if (code === "ECONNRESET" || code === "UND_ERR_SOCKET") return "انقطع الاتصال بالخادم";
      if (code === "ENETUNREACH" || code === "EHOSTUNREACH") return "تعذر الوصول إلى شبكة الخادم";
      if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" || /^UND_ERR_.*_TIMEOUT$/.test(code))
        return "انتهت مهلة الرد";
      if (/CERT|TLS|SSL|UNABLE_TO_VERIFY_LEAF_SIGNATURE|EPROTO/.test(code))
        return "مشكلة في شهادة أو اتصال SSL/TLS";
    }
    if (cause) pending.push(cause);
    if (Array.isArray(errors)) pending.push(...errors);
  }
  return error instanceof TypeError ? "تعذر الاتصال" : undefined;
}
const query = "/api/method/frappe.desk.query_report.run";
type Check = { label: string; ok: boolean; value: string };
export type HealthResult = {
  id: string;
  name: string;
  ok: boolean | null;
  ms: number;
  issue: string;
  checks: Check[];
};
export async function checkBranches(scope: Map<string, Set<string>>, mode: HealthMode, today: string) {
  const configs = await branchConnections();
  const queue = branchOptions.filter((b) => scope.has(b.id));
  const deadline = Date.now() + (mode === "full" ? 75000 : 30000);
  const rows: HealthResult[] = queue.map((b) => ({
    id: b.id,
    name: b.label,
    ok: null,
    ms: 0,
    issue: "لم يكتمل الفحص",
    checks: [],
  }));
  async function check(row: HealthResult, c: ErpConnection, keys: Set<string>) {
    const start = Date.now();
    function request(path: string, params: Record<string, string>, limit = 8000) {
      const ms = Math.min(limit, deadline - Date.now());
      if (ms <= 0) throw Error("budget");
      return stockRequest(c, path, params, ms);
    }
    try {
      const company = await request("/api/resource/Company/" + encodeURIComponent(c.company), {
        fields: '["name"]',
      });
      if (typeof company?.data?.name !== "string") throw Error("invalid");
      row.ok = company.data.name === c.company;
      row.issue = row.ok ? "" : "تعذر مطابقة الشركة";
    } catch (error) {
      const issue = reason(error);
      row.issue = issue ?? "تعذر التحقق";
      row.ok = issue ? false : null;
    }
    row.ms = Date.now() - start;
    if (mode === "details" && row.ok) {
      const shared = configs.some(
        (other) =>
          other.id !== c.id &&
          scope.has(other.id) &&
          other.url.replace(/\/+$/, "") === c.url.replace(/\/+$/, "") &&
          other.company === c.company,
      );
      row.checks.push({
        label: "مطابقة الشركة",
        ok: !shared,
        value: shared ? "نفس الشركة مربوطة بفرع آخر" : "تمت",
      });
      row.checks.push({
        label: "مصدر الربط",
        ok: true,
        value: c.source === "saved" ? "الإعدادات المحفوظة" : "إعدادات الخادم",
      });
    }
    if (mode === "quick" || mode === "details" || row.ok !== true) return;
    const has = (...names: string[]) => names.some((name) => keys.has(name));
    async function add(label: string, work: () => Promise<string>) {
      try {
        row.checks.push({ label, ok: true, value: await work() });
      } catch (error) {
        row.checks.push({ label, ok: false, value: reason(error) ?? "تعذر التحقق" });
      }
    }
    async function latest(kind: string, extra: string[][] = [], fields = ["posting_date"]) {
      const filters = [
        ["company", "=", c.company],
        ["docstatus", "=", 1],
        ["posting_date", "<=", today],
        ...extra,
      ];
      const r = await request("/api/resource/" + encodeURIComponent(kind), {
        fields: JSON.stringify(fields),
        filters: JSON.stringify(filters),
        order_by: "posting_date desc",
        limit_page_length: "1",
      });
      if (!Array.isArray(r?.data)) throw Error("invalid");
      if (!r.data.length) return "لا توجد حركة";
      const date = r.data[0]?.posting_date;
      if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) || date > today) throw Error("invalid");
      return date;
    }
    if (has("sales_center", "sales_today", "sales_month", "branch_manager"))
      await add("آخر فاتورة", () => latest("Sales Invoice", [["is_return", "=", "0"]]));
    if (has("sales_center", "customer_group_collections"))
      await add("آخر قبض", () =>
        latest("Payment Entry", [
          ["party_type", "=", "Customer"],
          ["payment_type", "=", "Receive"],
        ]),
      );
    if (mode === "activity") return;
    if (has("sales_center", "sales_today", "sales_month", "branch_manager"))
      await add("المرتجعات", () => latest("Sales Invoice", [["is_return", "=", "1"]]));
    if (has("reps_center"))
      await add("المندوبين", () => latest("Sales Invoice", [], ["posting_date", "sales_team.sales_person"]));
    function report(label: string, name: string, from: string, extra: Record<string, string | number> = {}) {
      return add(label, async () => {
        const result = await request(
          query,
          {
            report_name: name,
            ignore_prepared_report: "1",
            filters: JSON.stringify({ company: c.company, from_date: from, to_date: today, ...extra }),
          },
          12000,
        );
        if (!Array.isArray(result?.message?.result)) throw Error("invalid");
        return result.message.result.length ? "متاح" : "بدون حركة";
      });
    }
    const year = today.slice(0, 4) + "-01-01";
    if (has("receivables", "branch_manager"))
      await report("المديونية", "Garrara Customer Ledger Summary", year);
    if (has("branch_manager")) await report("الموردين", "Garrara Supplier Ledger Summary", year);
    if (has("stock")) await report("المخزون", "Stock Balance", today);
    if (has("customer_group_profit"))
      await report("الأرباح", "Gross Profit", today, {
        group_by: "Customer Group",
        include_returned_invoices: 1,
      });
  }
  const iterator = rows.values();
  async function worker() {
    for (const row of iterator) {
      if (Date.now() >= deadline) return;
      const config = configs.find((c) => c.id === row.id);
      if (!config?.url || !config.company || !config.key || !config.secret) {
        row.issue = "إعدادات ناقصة";
        continue;
      }
      await check(row, config, scope.get(row.id)!);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  // Log only branch IDs and our own diagnostic labels. Never log request data,
  // URLs, response bodies, credentials or the original error.
  for (const row of rows) {
    const failures = row.checks.filter((check) => !check.ok).map((check) => [check.label, check.value]);
    if (row.ok !== true || failures.length) {
      console.warn("ERPNext branch check", JSON.stringify({
        branch: row.id, mode, companyMs: row.ms, issue: row.issue, failures,
      }));
    }
  }
  return rows;
}

export function healthText(rows: HealthResult[], mode: HealthMode, admin: boolean) {
  const connected = rows.filter((r) => r.ok).length;
  const title = {
    quick: "اتصال الفروع",
    full: "فحص مصادر التقارير",
    activity: "آخر حركة معتمدة",
    details: "تفاصيل الاتصال",
  };
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Tripoli",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date());
  const out = ["📡 *" + title[mode] + "* · " + time + " طرابلس", "متصل " + connected + " من " + rows.length];
  for (const row of rows) {
    const slow = row.ms >= 5000;
    const partial = row.checks.some((c) => !c.ok);
    const icon = row.ok === null ? "⚪" : !row.ok ? "🔴" : slow || partial ? "🟡" : "🟢";
    const status = row.ok
      ? slow
        ? "بطيء"
        : "متصل"
      : admin
        ? row.issue
        : row.ok === false
          ? "فشل الاتصال بالشركة"
          : "تعذر التحقق";
    const latency = row.ms >= 100 ? (row.ms / 1000).toFixed(1) + " ث"
      : row.ms > 0 ? row.ms + " مللي ثانية"
      : row.ok !== null ? "أقل من مللي ثانية" : "";
    out.push(`\n${icon} *${row.name}* — ${status}${latency ? " · " + latency : ""}`);
    for (const c of row.checks)
      out.push((c.ok ? "✅ " : "⚠️ ") + c.label + " · " + (c.ok || admin ? c.value : "تعذر التحقق"));
    if (row.ok && !row.checks.length && mode === "activity") out.push("لا توجد صلاحية لعرض الحركة");
  }
  if (mode === "full") {
    const complete = rows.filter(
      (row) => row.ok && row.checks.length && row.checks.every((check) => check.ok),
    ).length;
    out.splice(2, 0, "نجحت كل القراءات المصرح بها في " + complete + " من " + rows.length);
  }
  if (admin && rows.some((row) => row.issue.includes("ENOTFOUND") ||
    row.checks.some((check) => !check.ok && check.value.includes("ENOTFOUND")))) {
    out.push("\nفشل العثور على اسم الخادم قبل التحقق من صلاحيات API. راجع صلاحية النطاق وتفويض DNS.");
  }
  out.push(
    mode === "activity"
      ? "\nالتواريخ حسب القيد. العطلات وقلة الحركة ما تعنيش انقطاع."
      : mode === "full"
        ? "\nالفحص يختبر قراءة مصادر التقارير المصرح بها، حتى لو ما فيش حركة."
        : "\nالفحص السريع يتحقق من الوصول للشركة فقط.",
  );
  return out.join("\n");
}
