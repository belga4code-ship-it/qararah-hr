import "server-only";
import { createHash } from "node:crypto";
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
import { pilotOptions, pilotPhone, type PilotList } from "./whatsapp-owner";
import { ownerFinance } from "./whatsapp-owner-finance";
import { periodReport } from "./whatsapp-period-report";
import {
  stockCategories,
  stockQuery,
  type StockCategory,
  searchProducts,
  productReport,
  type Product,
} from "./whatsapp-pilot-stock";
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
type Period = "month" | "lastMonth" | "week" | "branches";
type Entry = { label: string; command: string; detail?: string };
type ListSpec = { title: string; entries: Entry[] };
type Trial = {
  category?: StockCategory;
  card?: "receipts" | "debts" | "profit" | "balance";
  choices?: string[];
  page?: number;
  warning?: string;
  token?: string;
  products?: Product[];
  selected?: Product;
  period?: Period;
};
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
  ["الشهر اللي فات", "lastMonth"],
  ["الشهر الماضي", "lastMonth"],
  ["مبيعات الشهر السابق", "lastMonth"],
  ["الفروع", "branches"],
  ["المزيد", "more"],
  ["القائمه", "home"],
  ["الرئيسيه", "home"],
]);

async function monthlyFinance(ids: string[], today: string, debt: boolean, rows: ReportExport["rows"]) {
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
          rows.push([id, unit, ...(debt ? [v.open, v.end, v.end - v.open] : [v.paid])]);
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
  if (
    typeof user.owner_mode !== "boolean" ||
    !pilotPhone(phone, user.id, user.owner_mode) ||
    !usesSimplifiedReports(user)
  )
    return null;
  const db = createAdminClient();
  const table = "whatsapp_center_sessions";
  const listReply = /^اختيار القائمة (10|[1-9]) #([a-f0-9]{32})$/.exec(phrase);
  const digit = /^(10|[1-9])$/.exec(centerInput(phrase));
  const invalid = {
    status: "success" as const,
    userName: user.name,
    reportKey: "help",
    branch: null,
    source: null,
    text: "القائمة مش متاحة أو الاختيار غلط. افتح 00 أو ابعث اسم الصنف من جديد.",
  };
  let loaded: Trial | undefined;
  if (save && (listReply || digit)) {
    const { data, error } = await db
      .from(table)
      .select("state")
      .eq("phone", phone)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (error) return invalid;
    loaded = data?.state?.pilot;
    if (listReply && listReply[2] !== loaded?.token) return invalid;
    if (listReply || loaded?.choices?.length) {
      const selected = loaded?.choices?.[Number((listReply || digit)![1]) - 1];
      if (!selected) return invalid;
      if (selected === "أعلى 20 مديونية") return { forward: selected };
      phrase = selected;
      if (["المندوبين", "فحص الفروع", "كل التقارير"].includes(selected)) {
        const cleared = await db
          .from(table)
          .delete()
          .eq("phone", phone)
          .eq("state->pilot->>token", loaded?.token);
        if (cleared.error) return invalid;
        return { forward: selected };
      }
    }
  } else if (listReply) return invalid;
  const token = phrase.match(/ #([a-f0-9]{32})$/)?.[1];
  const raw = centerInput(token ? phrase.slice(0, -34) : phrase);
  let action = starts.get(raw) === "home" ? "home" : aliases.get(raw);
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
  if (!action && !choice && ((!/[\p{L}]/u.test(phrase) && !/^\d{5,6}$/.test(raw)) || phrase.length > 96))
    return null;
  if (!choice && explicit && (isReportAlias(phrase) || commands.some((c) => c.phrase === phrase)))
    return null;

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
    spec?: ListSpec,
  ) {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    let listMenu: PilotList | undefined;
    if (spec?.entries.length) {
      const clip = (s: string, n: number) =>
        s.length <= n ? s : s.slice(0, n - 1).replace(/[\ud800-\udbff]$/, "") + "…";
      const rows = spec.entries.map(({ label, detail }, i) => ({
        id: "qararah.pilot.row" + (i + 1) + "." + nonce,
        title: clip(i + 1 + ". " + label, 24),
        ...(detail ? { description: clip(detail, 72) } : {}),
      }));
      listMenu = {
        body: "اضغط باش تختار، أو ابعث رقم الخيار",
        buttonText: spec.title,
        sections: [{ title: spec.title, rows }],
      };
      text +=
        "\n\n" +
        spec.entries
          .map(({ label, detail }, i) => "*" + (i + 1) + "*  " + label + (detail ? " · " + detail : ""))
          .join("\n");
    }
    const options: { id: string; text: string }[] = buttons.flatMap((name) => {
      const item = pilotOptions.find(([id]) => id === name);
      return item && allowed(item[3]) && (name !== "movement" || allowed("movement"))
        ? [{ id: "qararah.pilot." + name, text: name === "month" && trial.period === "lastMonth" ? "📅 الشهر الحالي" : item[1] }]
        : [];
    });
    if (trial.products && !trial.selected) {
      options.splice(
        0,
        options.length,
        ...trial.products.slice(trial.page ?? 0, (trial.page ?? 0) + 3).map((_, i) => ({
          id: "qararah.pilot.pick" + ((trial.page ?? 0) + i + 1) + "." + nonce,
          text: "صنف " + (i + 1),
        })),
      );
    } else if (trial.selected || trial.period || trial.card) {
      for (const item of options)
        if (/\.(movement|warehouses|prices|balance|salesMore|salesBack|download|details|cardPdf|pdf|excel)$/.test(item.id))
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
          !pilotPhone(phone, fresh.data.id, fresh.data.owner_mode) ||
          fresh.data.owner_mode !== user.owner_mode ||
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
        state: {
          step: "home",
          pilot: { ...trial, choices: spec?.entries.map((e) => e.command), token: nonce },
        },
        expires_at: new Date(Date.now() + 900000).toISOString(),
      });
      if (error) return reply("تعذر حفظ الجلسة. جرب توا مرة ثانية.");
    }
    return {
      ...reply(text + "\n\n00 الرئيسية · المزيد"),
      reportKey: key,
      branch: "holding",
      source: key === "help" ? null : "ERPNext",
      ...(save ? { listMenu, quickMenu: { body: "اختار شن تبي", buttons: options }, ...payload } : {}),
    };
  }
  const reportButtons = (period: Period): Action[] => [
    period === "lastMonth" ? "month" : "lastMonth", "branches", "salesMore",
  ];
  function choices(names: Action[]): Entry[] {
    return names.flatMap((key) => {
      const option = pilotOptions.find((item) => item[0] === key);
      if (!option || !allowed(option[3])) return [];
      if (["movement", "sixSales", "lastSale"].includes(key) && !allowed("movement")) return [];
      return [{ label: key === "movement" ? "📈 مبيعات الشهر" : option[1], command: option[2] }];
    });
  }
  function results(products: Product[], page = 0, warning = "") {
    if (!products.length || page < 0 || page >= products.length) return expired();
    if (!products.every((p) => p.ids.every((id) => ids("stock").includes(id)))) return denied();
    const room = page ? 9 : 10;
    const more = products.length - page > room;
    const chunk = products.slice(page, page + room - Number(more));
    const entries: Entry[] = chunk.map((item, i) => ({
      label: item.name,
      detail: [
        item.code,
        item.unit,
        (item.availableIds ?? item.ids)
          .map((id) => {
            const branch = branchOptions.find((b) => b.id === id)?.label ?? id;
            const qty = item.quantities?.[id];
            return qty === undefined
              ? branch
              : branch + " " + qty.toLocaleString("en-US", { maximumFractionDigits: 3 });
          })
          .join("، "),
        item.group,
      ]
        .filter(Boolean)
        .join(" · "),
      command: "صنف " + (page + i + 1),
    }));
    if (more) entries.push({ label: "⬅ عرض باقي الأصناف", command: "الصفحة التالية" });
    if (page) entries.push({ label: "➡ الصفحة السابقة", command: "الصفحة السابقة" });
    return send(
      [
        warning,
        "📦 *نتائج البحث* · " + (page + 1) + "–" + (page + chunk.length) + " من " + products.length,
        "الرصيد وقت البحث. اختار الصنف أو ابعث رقمه باش نحدّث الكمية.",
      ]
        .filter(Boolean)
        .join("\n"),
      ["home"],
      { products, page, warning },
      "stock",
      {},
      { title: "عرض الأصناف", entries },
    );
  }
  if (action === "home") {
    const top = ids("customer_group_collections").some(id => id !== "holding");
    const entries = choices(["month", "week", ...(top ? [] : ["receipts" as const]), "debts",
      "profit", "stock", "branches", "reps", "health", "more"]);
    if (top) entries.splice(2, 0, { label: "مديونية الزبائن", command: "أعلى 20 مديونية" });
    return send("مرحبتين بيك يا " + user.name + " 👋\nاختار من قائمة قرارة أو ابعث اسم الصنف.",
      root, {}, "help", {}, { title: "قائمة قرارة", entries });
  }
  if (action === "sales") {
    if (!access.has("sales_center")) return denied();
    return send("📊 اختار تقرير المبيعات", ["month", "week", "lastMonth"]);
  }
  if (action === "finance")
    return send("💰 تحصيل الشهر · مديونيات الشهر · أرباح الشهر", ["receipts", "debts", "profit"]);
  if (action === "stock") {
    if (!access.has("stock")) return denied();
    return send(
      "📦 اختار نوع المخزون، وبعدها ابعث اسم الصنف أو الكود.",
      back,
      {},
      "stock",
      {},
      {
        title: "تصنيفات المخزون",
        entries: stockCategories.map(([, label, aliases]) => ({ label, command: aliases[0] })),
      },
    );
  }
  if (action === "more")
    return send("تقدر تفتح التقارير القديمة أو تفحص الفروع. اكتب «كل التقارير» للقائمة الكاملة.", back);
  try {
    let trial: Trial = loaded ?? {};
    if (
      choice ||
      (action &&
        [
          "details",
          "cardPdf",
          "results",
          "next",
          "prev",
          "sixSales",
          "lastSale",
          "movement",
          "prices",
          "balance",
          "warehouses",
          "salesMore",
          "salesBack",
          "download",
          "pdf",
          "excel",
        ].includes(action))
    ) {
      if (!save) return expired();
      if (!loaded) {
        const { data, error } = await db
          .from(table)
          .select("state")
          .eq("phone", phone)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        if (error || !data?.state?.pilot) return expired();
        trial = data.state.pilot;
      }
      if (token && token !== trial.token) return expired();
    }
    const output = action === "details" || action === "cardPdf" ? action : "image";
    if (output !== "image") {
      if (!trial.card) return expired();
      action = trial.card;
    }
    const rows: ReportExport["rows"] = [];
    function card(
      kind: NonNullable<Trial["card"]>,
      key: string,
      title: string,
      columns: string[],
      state: Trial = {},
      spec?: ListSpec,
      note = "",
    ) {
      const stock = kind === "balance";
      const branches = stock && state.selected ? state.selected.ids : ids(key);
      const table = branches.flatMap((id) => {
        const name = branchOptions.find((b) => b.id === id)?.label ?? id;
        const matches = rows.filter((row) => row[0] === id);
        return matches.length
          ? matches.map((row) => [name, ...row.slice(1)])
          : [[name, ...columns.slice(1).map(() => null)]];
      });
      const report: ReportExport = {
        key: "pilot_" + kind,
        branchId: "holding",
        branch: "الفروع المصرح بها",
        title,
        period: stock ? today : today.slice(0, 8) + "01 – " + today,
        source: "ERPNext",
        updatedAt: today,
        columns,
        rows: table,
        summary: [
          ...note.split("\n"),
          table.some((r) => r.includes(null)) ? "بيانات جزئية • الإجمالي للمتاح فقط" : "",
        ].filter(Boolean),
      };
      let payload: Payload = {};
      if (output === "image") payload = { imageReport: report };
      if (output === "cardPdf") {
        const retryPermissions = commands
          .filter(
            (c) =>
              (c.report_key === key || (stock && c.report_key === "sales_center")) &&
              branches.includes(c.branch_id) &&
              canRunCommand(user, c),
          )
          .map((c) => c.phrase);
        if (!retryPermissions.length) return denied();
        payload = {
          document: { ...report, formats: ["pdf"], retryPermissions },
          retryCommand: retryPermissions[0],
        };
      }
      return send(
        output === "cardPdf" ? title + " · " + today : summary,
        stock ? ["prices", "movement", "warehouses"] : ["details", "cardPdf", "home"],
        { ...state, card: kind },
        key,
        payload,
        spec,
      );
    }
    let summary = "";
    if (action === "results" || action === "prev" || action === "next") {
      const offset = trial.page ?? 0;
      const page =
        action === "next"
          ? offset + (offset ? 8 : 9)
          : action === "prev"
            ? offset === 9
              ? 0
              : offset - 8
            : offset;
      return results(trial.products ?? [], page, trial.warning);
    }
    if (action === "salesMore" || action === "salesBack") {
      if (!trial.period) return expired();
      if (!access.has("sales_center")) return denied();
      return action === "salesMore"
        ? send("خيارات إضافية للتقرير", ["reps", "download", "salesBack"], { period: trial.period })
        : send("خيارات تقرير الفروع", reportButtons(trial.period), { period: trial.period });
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
      action === "lastMonth" ||
      action === "week" ||
      action === "branches" ||
      action === "pdf" ||
      action === "excel"
    ) {
      const format = action === "pdf" || action === "excel" ? action : null;
      const period = format ? trial.period : action;
      if (!period || period === "pdf" || period === "excel") return expired();
      if (!access.has("sales_center")) return denied();
      // The Tameer manager's previous-month rollup excludes FK, including downloads.
      const excludeHolding = period === "lastMonth" && createHash("sha256").update(phone).digest("hex") ===
        "fee50bd6ef3fc7a0cbeb31a9f23167a05e82723c874ce2cb6980ce9265113d38";
      const salesIds = ids("sales_center").filter(id => !excludeHolding || id !== "holding");
      if (!salesIds.length) return denied();
      const report = await periodReport(salesIds, period, today);
      const retryPermissions = commands
        .filter(
          (c) =>
            c.report_key === "sales_center" &&
            salesIds.includes(c.branch_id) &&
            canRunCommand(user, c),
        )
        .map((c) => c.phrase);
      return send(
        report.summary.join("\n\n"),
        reportButtons(period),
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
      const debt = action === "debts";
      summary = await monthlyFinance(ids("customer_group_collections"), today, debt, rows);
      return card(action, "customer_group_collections", debt ? "مديونيات الشهر" : "تحصيل الشهر", [
        "الفرع",
        "العملة",
        ...(debt ? ["أول الشهر", "الحالي", "التغيّر"] : ["المقبوضات"]),
      ]);
    }
    if (action === "profit" || action === "overdue") {
      const key = action === "profit" ? "customer_group_profit" : "receivables";
      if (!access.has(key)) return denied();
      summary = await ownerFinance(
        { [key]: ids(key) },
        action === "profit" ? "profit" : "finance",
        today,
        (...row) => rows.push(row),
      );
      if (action === "profit")
        return card(
          "profit",
          key,
          "الربح الإجمالي الأولي",
          ["الفرع", "العملة", "الربح", "الهامش %", "التغيّر"],
          {},
          undefined,
          summary.split("\n")[1] || "",
        );
      return send(summary, ["finance", "more", "home"], {}, key);
    }
    if (!access.has("stock")) return denied();
    let product = choice ? trial.products?.[Number(choice[1]) - 1] : trial.selected;
    let warning = "";
    if (!choice && !action) {
      const parsed = stockQuery(
        (explicit?.[1] ?? raw)
          .replace(
            /^(?:نبي (?:نبحث|ندور)(?: علي| على| عن)?|دور علي|دور على|(?:قداش|كم|شن) (?:عندنا|متوفر|فيه)(?: من)?|هل عندنا|عندنا) +/,
            "",
          )
          .replace(/ +(?:في المخزون|بالمخزون|في المخازن)$/, "")
          .replace(/ +مقاس +(?=\d)/g, " "),
      );
      let category = parsed.category;
      if (!category && save) {
        const { data, error } = await db
          .from(table)
          .select("state")
          .eq("phone", phone)
          .gt("expires_at", new Date().toISOString())
          .maybeSingle();
        if (error) return invalid;
        category = data?.state?.pilot?.category;
      }
      const title = stockCategories.find(([key]) => key === category)?.[1];
      if (!parsed.query && title)
        return send(
          title + "\nابعث اسم الصنف أو الكود. لتغيير النوع اضغط المخزون.",
          ["stock", "home"],
          { category },
          "stock",
        );
      const found = await searchProducts(ids("stock"), parsed.query, category, today);
      warning = found.warning;
      if (!found.products.length)
        return send(
          [title, warning, "ما لقيناش صنف مطابق برصيد موجب مؤكّد. جرّب الكود أو جزء من الاسم."]
            .filter(Boolean)
            .join("\n"),
          ["stock", "home", "more"],
          { category },
          "stock",
        );
      if (found.products.length > 1) return results(found.products, 0, warning);
      product = found.products[0];
    }
    if (!product) return expired();
    const mode =
      action === "sixSales" ||
      action === "lastSale" ||
      action === "warehouses" ||
      action === "movement" ||
      action === "prices"
        ? action
        : "balance";
    const scope = ids("stock").filter(
      (id) => !["movement", "lastSale", "sixSales"].includes(mode) || ids("sales_center").includes(id),
    );
    if (!product.ids.every((id) => scope.includes(id))) return denied();
    const report = await productReport(
      product,
      product.ids,
      today,
      mode,
      mode === "balance" && save
        ? {
            sales: ids("sales_center"),
            record: (id, qty, sold, price) => rows.push([id, product.unit, qty, sold, price]),
          }
        : undefined,
    );
    const buttons: Action[] =
      mode === "balance" ? ["prices", "movement", "warehouses"] : ["balance", "stock", "home"];
    const entries = choices([
      "prices",
      "warehouses",
      "movement",
      "sixSales",
      "lastSale",
      "stock",
      ...(trial.products ? ["results" as const] : []),
      "home",
    ]);
    if (mode === "balance") {
      if (save && !rows.some((row) => typeof row[2] === "number")) {
        return send(
          "تعذّر تحديث رصيد " +
            product.name +
            " (" +
            product.code +
            "). جرّب الرصيد مرة ثانية أو افحص اتصال الفروع.",
          ["balance", trial.products ? "results" : "stock", "home"],
          { ...trial, selected: product },
          "stock",
        );
      }
      summary = [warning, report].filter(Boolean).join("\n");
      entries.push(...choices(["details", "cardPdf"]));
      return card(
        "balance",
        "stock",
        "رصيد الصنف",
        ["الفرع", "الوحدة", "الرصيد", "بيع الشهر", "سعر الوحدة"],
        { ...trial, selected: product, warning: warning || trial.warning },
        { title: "خيارات الصنف", entries },
        [product.name, "كود الصنف · " + product.code, warning || trial.warning].filter(Boolean).join("\n"),
      );
    }
    return send(
      [warning, report].filter(Boolean).join("\n"),
      buttons,
      { ...trial, selected: product },
      "stock",
      {},
      { title: "خيارات الصنف", entries },
    );
  } catch {
    return reply("تعذرت قراءة التقرير. جرّب «فحص الفروع» أو 00 للرئيسية.");
  }
}
