import "server-only";
import { createAdminClient } from "./supabase/admin";
import { cancelBranchDialogue } from "./whatsapp-branch-dialogue-store";
import { branchOptions, branchDetailRequest, isBranchDetailMenu } from "./whatsapp-branch-dialogue-policy";
import { parseGroupInteraction } from "./whatsapp-group-interaction";
import {
  canRunCommand,
  usesSimplifiedReports,
  isNumericReportCommand,
  isReportAlias,
  isHelpCommand,
} from "./whatsapp-report-policy";
import { centerInput, isCenterInput, starts } from "./whatsapp-center-input";
import { pilotOptions, pilotPhone } from "./whatsapp-owner";
import { ownerFinance } from "./whatsapp-owner-finance";
import { periodReport } from "./whatsapp-period-report";
import { searchProducts, productReport, type Product } from "./whatsapp-pilot-stock";
import { fetchCustomerGroupCollections } from "./erpnext-group-collections";
import { amount } from "./sales-command";
import type { ReportExport } from "./whatsapp-report-export";

type User = NonNullable<Parameters<typeof canRunCommand>[0]> & {
  id?: string;
  name: string;
  owner_mode?: boolean;
  simplified_reports?: boolean;
};
type Command = NonNullable<Parameters<typeof canRunCommand>[1]>;
type Action = (typeof pilotOptions)[number][0];
type Period = "month" | "week" | "branches";
type Trial = { token?: string; products?: Product[]; selected?: Product; period?: Period };
type Payload = { imageReport?: ReportExport; document?: ReportExport; retryCommand?: string };
const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 3 });
const aliases = new Map<string, Action>([
  ...pilotOptions.map(([key, , word]) => [centerInput(word), key] as const),
  ["المبيعات", "sales"],
  ["التحصيل", "receipts"],
  ["الارباح", "profit"],
  ["الديون", "debts"],
  ["المديونيات", "debts"],
  ["المخزون", "stock"],
  ["المخازن", "warehouses"],
  ["الاسعار", "prices"],
  ["الاسبوع", "week"],
  ["الشهر", "month"],
  ["الفروع", "branches"],
  ["المزيد", "more"],
  ["القائمه", "home"],
  ["الرئيسيه", "home"],
]);

async function monthlyFinance(ids: string[], today: string, debt: boolean) {
  const from = today.slice(0, 8) + "01";
  const lines = ["*" + (debt ? "مديونيات الشهر" : "تحصيل الشهر") + "* · " + from + " – " + today];
  const totals = new Map<string, { open: number; end: number; paid: number }>();
  const iterator = ids.values(),
    values = new Map<string, string[]>();
  const deadline = Date.now() + 65000;
  async function worker() {
    for (const id of iterator) {
      if (Date.now() >= deadline) return;
      try {
        const report = await fetchCustomerGroupCollections(
          id,
          Number(today.slice(0, 4)),
          Number(today.slice(5, 7)),
          { from, asOf: today, includeCustomers: false },
        );
        if (report.asOf !== today || !report.rows.length || (!debt && !report.receiptsAvailable)) continue;
        const grouped = new Map<string, { open: number; end: number; paid: number }>();
        for (const row of report.rows) {
          const code = row.currency;
          if (!/^[A-Z]{3}$/.test(code)) throw Error("currency");
          const v = grouped.get(code) ?? { open: 0, end: 0, paid: 0 };
          if (debt) {
            v.open += amount(row.openingDebt);
            v.end += amount(row.closingDebt);
          } else v.paid += amount(row.totalCashReceived);
          grouped.set(code, v);
        }
        const result: string[] = [];
        for (const [unit, v] of grouped) {
          const sum = totals.get(unit) ?? { open: 0, end: 0, paid: 0 };
          sum.open += v.open;
          sum.end += v.end;
          sum.paid += v.paid;
          totals.set(unit, sum);
          result.push(
            (debt ? "أول الشهر " + fmt(v.open) + " · توا " + fmt(v.end) : fmt(v.paid)) + " " + unit,
          );
        }
        values.set(id, result);
      } catch {
        /* Omit unavailable branches from the displayed subtotal. */
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (values.size !== ids.length)
    lines.push("⚠️ البيانات متاحة لـ " + values.size + " من " + ids.length + " فروع");
  for (const [unit, v] of totals)
    lines.push(
      "*" +
        (debt
          ? "الرصيد الحالي " + fmt(v.end) + " · التغيّر " + fmt(v.end - v.open)
          : "إجمالي التحصيل " + fmt(v.paid)) +
        " " +
        unit +
        "*",
    );
  for (const id of ids)
    lines.push(
      branchOptions.find((b) => b.id === id)?.label + " · " + (values.get(id)?.join("، ") ?? "مش متاح"),
    );
  return lines.join("\n\n");
}

export async function handlePilot(
  phone: string,
  phrase: string,
  user: User,
  commands: Command[],
  save: boolean,
  today: string,
  assertAccess: () => void,
) {
  if (!pilotPhone(phone, user.id) || !usesSimplifiedReports(user) || user.owner_mode !== false) return null;
  const token = phrase.match(/ #([a-f0-9]{32})$/)?.[1];
  const raw = centerInput(token ? phrase.slice(0, -34) : phrase);
  const action = starts.get(raw) === "home" ? "home" : aliases.get(raw);
  if (action === "reps" || action === "health" || raw === "كل التقارير") return null;
  const choice = /^صنف (\d{1,2})$/.exec(raw);
  const explicit = /^(?:ابحث عن|بحث|صنف|مخزون)\s+(.+)$/.exec(raw);
  if (
    !action &&
    !choice &&
    !explicit &&
    (isCenterInput(phrase) ||
      isHelpCommand(phrase) ||
      isNumericReportCommand(phrase) ||
      isReportAlias(phrase) ||
      parseGroupInteraction(phrase) ||
      branchDetailRequest(phrase) ||
      isBranchDetailMenu(phrase) ||
      commands.some((c) => c.phrase === phrase))
  )
    return null;
  if (!action && !choice && (!/[\p{L}]/u.test(phrase) || phrase.length > 96)) return null;
  if (!choice && explicit && (isReportAlias(phrase) || commands.some((c) => c.phrase === phrase)))
    return null;

  const db = createAdminClient();
  const access = new Map<string, string[]>();
  for (const c of commands) {
    if (!c.report_key || !canRunCommand(user, c) || !branchOptions.some((b) => b.id === c.branch_id))
      continue;
    const ids = access.get(c.report_key) ?? [];
    if (!ids.includes(c.branch_id)) ids.push(c.branch_id);
    access.set(c.report_key, ids);
  }
  const ids = (key: string) => access.get(key) ?? [];
  const allowed = (key: string) => {
    if (key === "finance")
      return ["customer_group_collections", "customer_group_profit", "receivables"].some((k) =>
        access.has(k),
      );
    if (key === "movement") return ids("stock").some((id) => ids("sales_center").includes(id));
    return !key || access.has(key);
  };
  const table = "whatsapp_center_sessions";
  const reply = (text: string) => ({
    status: "success" as const,
    userName: user.name,
    reportKey: "help",
    branch: null,
    source: null,
    text,
  });
  const denied = () => reply("ما عندكش صلاحية للتقرير. اكتب 00 للرئيسية.");
  const expired = () => reply("انتهت صلاحية الاختيار. ابعث اسم الصنف أو افتح التقرير من جديد.");
  const root: Action[] = ["sales", "finance", "stock"];
  const back: Action[] = ["home", "more", "health"];
  async function send(
    text: string,
    buttons: Action[],
    trial: Trial = {},
    key = "help",
    payload: Payload = {},
  ) {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    const options: { id: string; text: string }[] = buttons.flatMap((name) => {
      const item = pilotOptions.find(([id]) => id === name);
      return item && allowed(item[3]) && (name !== "movement" || allowed("movement"))
        ? [{ id: "qararah.pilot." + name, text: item[1] }]
        : [];
    });
    if (trial.products) {
      options.splice(
        0,
        options.length,
        ...trial.products
          .slice(0, 3)
          .map((_, i) => ({ id: "qararah.pilot.pick" + (i + 1) + "." + nonce, text: "صنف " + (i + 1) })),
      );
    } else if (trial.selected || trial.period) {
      for (const item of options)
        if (/\.(movement|warehouses|prices|balance|download|pdf|excel)$/.test(item.id))
          item.id += "." + nonce;
    }
    if (!options.length) options.push({ id: "qararah.pilot.home", text: "🏠 الرئيسية" });
    if (save) {
      if (key !== "help") {
        const [fresh, grants] = await Promise.all([
          db
            .from("whatsapp_report_users")
            .select("id,enabled,branch_id,allowed_commands,owner_mode,simplified_reports")
            .eq("phone", phone)
            .maybeSingle(),
          db
            .from("whatsapp_report_commands")
            .select("phrase,report_key,branch_id,enabled")
            .eq("enabled", true),
        ]);
        if (
          fresh.error ||
          grants.error ||
          !fresh.data ||
          fresh.data.id !== user.id ||
          !pilotPhone(phone, fresh.data.id) ||
          fresh.data.owner_mode !== false ||
          !usesSimplifiedReports(fresh.data) ||
          !grants.data
        )
          return denied();
        for (const [k, branches] of access)
          for (const id of branches)
            if (
              !grants.data.some(
                (c) => c.report_key === k && c.branch_id === id && canRunCommand(fresh.data, c),
              )
            )
              return denied();
      }
      await cancelBranchDialogue(phone);
      const { error } = await db.from(table).upsert({
        phone,
        state: { step: "home", pilot: { ...trial, token: nonce } },
        expires_at: new Date(Date.now() + 900000).toISOString(),
      });
      if (error) return reply("تعذر حفظ الجلسة. جرب توا مرة ثانية.");
    }
    return {
      ...reply(text + "\n\n00 الرئيسية · المزيد"),
      reportKey: key,
      branch: "holding",
      source: key === "help" ? null : "ERPNext",
      ...(save ? { quickMenu: { body: "اختار شن تبي", buttons: options }, ...payload } : {}),
    };
  }
  if (action === "home")
    return send(
      "مرحبتين بيك يا صاحب المشروع 👋\nالمبيعات · المالية · المخزون\nأو ابعث اسم الصنف مباشرة.",
      root,
    );
  if (action === "sales")
    return send("📊 مبيعات الشهر · مبيعات الأسبوع · مقارنة الفروع", ["month", "week", "branches"]);
  if (action === "finance")
    return send("💰 تحصيل الشهر · مديونيات الشهر · أرباح الشهر", ["receipts", "debts", "profit"]);
  if (action === "stock")
    return send("📦 ابعث اسم الصنف أو اكتب «بحث» وبعدها الكود. مثلاً داني رويال.", back);
  if (action === "more")
    return send("تقدر تفتح التقارير القديمة أو تفحص الفروع. اكتب «كل التقارير» للقائمة الكاملة.", back);
  try {
    let trial: Trial = {};
    if (
      choice ||
      (action && ["movement", "prices", "balance", "warehouses", "download", "pdf", "excel"].includes(action))
    ) {
      if (!save) return expired();
      const { data, error } = await db
        .from(table)
        .select("state")
        .eq("phone", phone)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
      if (error || !data?.state?.pilot) return expired();
      trial = data.state.pilot;
      if (token && token !== trial.token) return expired();
    }
    if (action === "download") {
      if (!trial.period) return expired();
      return send(
        "اختار PDF أو Excel للتقرير. البيانات تتحدّث وقت التحميل.",
        ["pdf", "excel", "home"],
        trial,
      );
    }
    assertAccess();
    if (
      action === "month" ||
      action === "week" ||
      action === "branches" ||
      action === "pdf" ||
      action === "excel"
    ) {
      const format = action === "pdf" || action === "excel" ? action : null;
      const period = format ? trial.period : action;
      if (!period || period === "pdf" || period === "excel") return expired();
      if (!access.has("sales_center")) return denied();
      const report = await periodReport(ids("sales_center"), period, today);
      const retryPermissions = commands
        .filter(
          (c) =>
            c.report_key === "sales_center" &&
            ids("sales_center").includes(c.branch_id) &&
            canRunCommand(user, c),
        )
        .map((c) => c.phrase);
      return send(
        report.summary.join("\n\n"),
        ["reps", "branches", "download"],
        { period },
        "sales_center",
        format
          ? {
              document: { ...report, formats: [format], retryPermissions },
              retryCommand: retryPermissions[0],
            }
          : { imageReport: report },
      );
    }
    if (action === "receipts" || action === "debts") {
      if (!access.has("customer_group_collections")) return denied();
      return send(
        await monthlyFinance(ids("customer_group_collections"), today, action === "debts"),
        ["overdue", "finance", "home"],
        {},
        "customer_group_collections",
      );
    }
    if (action === "profit" || action === "overdue") {
      const key = action === "profit" ? "customer_group_profit" : "receivables";
      if (!access.has(key)) return denied();
      const summary = await ownerFinance(
        { [key]: ids(key) },
        action === "profit" ? "profit" : "finance",
        today,
      );
      return send(summary, ["finance", "more", "home"], {}, key);
    }
    if (!access.has("stock")) return denied();
    let product = choice ? trial.products?.[Number(choice[1]) - 1] : trial.selected;
    let warning = "";
    if (!choice && !action) {
      const found = await searchProducts(ids("stock"), explicit?.[1] ?? phrase);
      warning = found.warning;
      if (!found.products.length)
        return send(
          [warning, "ما لقيناش صنف مطابق. جرب الكود أو جزء من الاسم."].filter(Boolean).join("\n"),
          ["stock", "home", "more"],
          {},
          "stock",
        );
      if (found.products.length > 1) {
        const list = found.products.map(
          (item, i) => "*صنف " + (i + 1) + "* · " + item.name + " · " + item.code + " · " + item.unit,
        );
        return send(
          [warning, "اختار بالزر أو اكتب «صنف» وبعدها الرقم، زي «صنف 1».", ...list]
            .filter(Boolean)
            .join("\n\n"),
          ["stock", "home", "more"],
          { products: found.products },
          "stock",
        );
      }
      product = found.products[0];
    }
    if (!product) return expired();
    const mode = action === "warehouses" || action === "movement" || action === "prices" ? action : "balance";
    const scope = ids("stock").filter((id) => mode !== "movement" || ids("sales_center").includes(id));
    if (!product.ids.every((id) => scope.includes(id))) return denied();
    const report = await productReport(product, scope, today, mode);
    const buttons: Action[] =
      mode === "balance" ? ["prices", "movement", "warehouses"] : ["balance", "stock", "home"];
    return send([warning, report].filter(Boolean).join("\n"), buttons, { selected: product }, "stock");
  } catch {
    return reply("تعذرت قراءة التقرير. جرّب «فحص الفروع» أو 00 للرئيسية.");
  }
}
