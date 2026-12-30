import type { ReportExport } from "./whatsapp-report-export";
import { handlePilot } from "@/lib/whatsapp-pilot";
import { checkBranches, mayCheck, healthAdmin, healthScope, healthText } from "@/lib/whatsapp-branch-health";
import { ownerFinance } from "@/lib/whatsapp-owner-finance";
import { periodReport } from "@/lib/whatsapp-period-report";
import { branchBars, salesView } from "@/lib/whatsapp-sales-view";
import { menuFor, lines } from "@/lib/whatsapp-menu";
import { executive } from "@/lib/whatsapp-executive";
import { readFavorites, removeFavorite, saveFavorite } from "@/lib/whatsapp-favorites";
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  healthButtons,
  pilotPhone,
  ownerMenu,
  ownerSummary,
  ownerButtons,
  managementButtons,
} from "@/lib/whatsapp-owner";
import {
  healthWords,
  centerInput,
  shortcuts,
  starts,
  isCenterInput,
  ownerWords,
} from "@/lib/whatsapp-center-input";
import { canRunCommand, helpMenu, isHelpCommand, usesSimplifiedReports } from "@/lib/whatsapp-report-policy";
import { branchOptions, regionOptions } from "@/lib/whatsapp-branch-dialogue-policy";
import { cancelBranchDialogue } from "@/lib/whatsapp-branch-dialogue-store";
import { period, shift, type Range } from "@/lib/sales-command";
import { monthRange } from "@/lib/rep-performance";
import { tripoliDate } from "@/lib/qararah-exchange";
import { centerSales } from "@/lib/whatsapp-center-sales";
import { centerReps } from "@/lib/whatsapp-center-reps";

type Command = Parameters<typeof helpMenu>[1][number];
type User = Parameters<typeof helpMenu>[0] & {
  id?: string;
  name: string;
  owner_mode?: boolean;
  simplified_reports?: boolean;
  greet_summary?: boolean;
};
const metrics = ["sales", "profit", "collections", "growth", "customers", "fresh"] as const;
export type CenterState = {
  ownerPage?: boolean;
  ownerPeriod?: string;
  brief?: boolean;
  preset?: string;
  section?: string;
  debt?: { userId: string; branch: string; phrase: string; asOf?: string; expanded?: ReportExport; replies: string[] };
  step: "debtMinimum" | "debtRank" | "home" | "topDebts" | "section" | "favorites" | "scope" | "period" | "metric" | "result" | "dates";
  key?: "sales_center" | "reps_center";
  ids?: string[];
  range?: Range;
  metric?: (typeof metrics)[number];
  detail?: number;
  shortcut?: string;
};
type State = CenterState;
const nav = "\n00 الرئيسية · 99 رجوع · «خروج» للأوامر القديمة";
const unavailable = "ما عندكش صلاحية لهذا الاختيار. اكتب «القائمة» باش تشوف المتاح.";
const expired = "الجلسة مش متاحة. اكتب «القائمة» من جديد.";
const table = "whatsapp_center_sessions";
export async function clearCenter(phone: string) {
  await createAdminClient().from(table).delete().eq("phone", phone);
}

export async function handleCenter(
  phone: string,
  phrase: string,
  user: User,
  commands: Command[],
  save: boolean,
  assertAccess: () => void,
) {
  let openTopDebts = false;
  if (usesSimplifiedReports(user) && typeof user.owner_mode === "boolean" && pilotPhone(phone, user.id,user.owner_mode)) {
    const pilot = await handlePilot(phone, phrase, user, commands, save, tripoliDate(), assertAccess);
    if (pilot && "forward" in pilot) {
      openTopDebts = pilot.forward === "أعلى 20 مديونية";
      phrase = pilot.forward;
    }
    else if (pilot) return pilot;
  }
  const raw = centerInput(phrase);
  const input = shortcuts.get(raw) || raw;
  const simplified = usesSimplifiedReports(user);
  const ownerWord = simplified ? ownerWords.get(input) : undefined;
  let shortcut = starts.get(input);
  const direct = commands.find(
    (c) => ["sales_center", "reps_center"].includes(c.report_key) && c.phrase === phrase,
  );
  const allowed = (key: State["key"]) =>
    commands.filter((c) => c.report_key === key && canRunCommand(user, c));
  const reply = (text: string) => ({
    status: "success" as const,
    userName: user.name,
    branch: null,
    reportKey: "help",
    source: null,
    text,
  });
  const mode = healthWords.get(input);
  if (mode) {
    const scope = healthScope(user, commands);
    const admin = healthAdmin(user, phone);
    if (!mayCheck(user, phone, scope, mode)) return reply(unavailable);
    try {
      assertAccess();
      const rows = await checkBranches(scope, mode, tripoliDate());
      // A slow ERP report can outlive a role or branch grant.
      if (save) {
        const db = createAdminClient();
        const [current, grants] = await Promise.all([
          db
            .from("whatsapp_report_users")
            .select("enabled,branch_id,allowed_commands,owner_mode")
            .eq("phone", phone)
            .maybeSingle(),
          db
            .from("whatsapp_report_commands")
            .select("phrase,branch_id,report_key,enabled")
            .eq("enabled", true),
        ]);
        if (
          current.error ||
          grants.error ||
          !current.data ||
          !grants.data ||
          (admin && !healthAdmin(current.data, phone))
        )
          return reply(unavailable);
        const fresh = healthScope(current.data, grants.data);
        if (!mayCheck(current.data, phone, fresh, mode)) return reply(unavailable);
        for (const [id, keys] of scope)
          for (const key of keys) if (!fresh.get(id)?.has(key)) return reply(unavailable);
      }
      return {
        ...reply(healthText(rows, mode, admin) + "\n\nفحص الفروع · فحص شامل · آخر حركة · 00"),
        reportKey: "branch_health",
        source: "ERPNext",
        ...(save ? { quickMenu: healthButtons(admin, mode === "details") } : {}),
      };
    } catch {
      return reply("تعذر فحص الاتصال حالياً. جرّب بعد شوية.");
    }
  }
  const db = createAdminClient();
  if (
    !openTopDebts &&
    !shortcut &&
    !direct &&
    (!isCenterInput(phrase) || isHelpCommand(phrase) || (!simplified && ownerWords.has(input)))
  ) {
    if (save) await clearCenter(phone);
    return null;
  }
  const today = tripoliDate();
  const last = shift(today.slice(0, 8) + "01", -1);
  const presetRange = (preset: string): Range =>
    preset === "5"
      ? { from: last.slice(0, 8) + "01", to: last }
      : period(preset === "6" ? 4 : Number(preset) - 1, today);
  const back = input === "رجوع";
  let state: State = { step: "home" };
  if (save) {
    const { data, error } = await db
      .from(table)
      .select("state")
      .eq("phone", phone)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (!error && data) state = data.state;
    else if (!shortcut && !direct && !ownerWord) {
      if (back) shortcut = "home";
      else
        return shortcuts.has(raw) || ["pdf", "excel", "اكسل", "خروج", "تحديث", "حفظ"].includes(input)
          ? reply(expired)
          : null;
    }
    if (shortcut || direct || ownerWord) await cancelBranchDialogue(phone);
    if (["خروج", "الغاء"].includes(input)) {
      await clearCenter(phone);
      return reply(helpMenu(user, commands));
    }
  } else if (!shortcut && !direct && !ownerWord) return null;

  const custom = /^حد (\d{1,12})$/.exec(input);
  if (state.step === "debtRank" && state.debt?.expanded?.key === "actual_debt" && (back || custom))
    state.step = "debtMinimum";
  if (state.step === "debtRank") {
    const debt = state.debt;
    if (!shortcut && !direct && (input === "pdf" || /^\d+$/.test(input))) {
      if (!debt || !user.id || debt.userId !== user.id || !commands.some(c => c.branch_id === debt.branch &&
        c.report_key === "customer_group_collections" && c.phrase === debt.phrase && canRunCommand(user, c))) {
        await clearCenter(phone);
        return reply(unavailable);
      }
      if (input === "pdf") {
        const branch = branchOptions.find(b => b.id === debt.branch && b.id !== "holding");
        if (!branch) return reply(unavailable);
        return { legacy: "أعلى 20 مديونية " + branch.label, debtPdf: { branch: debt.branch, asOf: debt.asOf ?? today, ...(debt.expanded ? { document: debt.expanded } : {}) } };
      }
      const detail = debt.replies[Number(input) - 1];
      if (!detail) return reply("اختر من 1 إلى " + debt.replies.length + " أو أرسل 00 للرئيسية.");
      return { ...reply(detail), branch: debt.branch, reportKey: "customer_group_collections", source: "ERPNext" };
    }
    state = { step: "home" };
  }
  const persist = async (s: State) => {
    if (!save) return true;
    const { error } = await db
      .from(table)
      .upsert({ phone, state: s, expires_at: new Date(Date.now() + 900000).toISOString() });
    return !error;
  };
  const show = async (s: State, text: string) =>
    reply((await persist(s)) ? text : "تعذر حفظ القائمة. تقدر تستعمل «مساعدة» للتقارير القديمة.");
  const debtBranches = branchOptions.filter(b => b.id !== "holding" && commands.some(c =>
    c.branch_id === b.id && c.report_key === "customer_group_collections" && canRunCommand(user, c)));
  const chooseDebtBranch = () => show(
    { step: "topDebts", section: "4", ids: debtBranches.map(b => b.id) },
    ["مديونية الزبائن الفعلية · اختار رقم الفرع", ...debtBranches.map(b => b.number + ". " + b.label)].join("\n") + nav,
  );
  const minimumMenu = (s: State, label: string) => show(s, label +
    " · اختار الحد الأدنى للمديونية\n1. بدون حد\n2. 1,000 فأكثر\n3. 5,000 فأكثر\n4. 10,000 فأكثر\n5. 50,000 فأكثر\nأو اكتب مثلاً «حد 2500»" + nav);
  if (openTopDebts) return debtBranches.length ? chooseDebtBranch() : reply(unavailable);
  const { items, choices } = menuFor(user, commands);
  const salesIds = branchOptions
    .filter((b) => allowed("sales_center").some((c) => c.branch_id === b.id))
    .map((b) => b.id);
  const repScope = (ids: string[]) =>
    ids.filter((id) => allowed("reps_center").some((c) => c.branch_id === id));
  if (simplified) {
    const keys = new Set(commands.filter((c) => canRunCommand(user, c)).map((c) => c.report_key));
    const owner = user.owner_mode === true;
    const menu = ownerMenu(keys, owner);
    const greeting = input.startsWith("السلام");
    const ownerHome = shortcut === "home" || (back && state.ownerPage);
    let action = ownerHome
      ? greeting && user.greet_summary && salesIds.length
        ? owner
          ? "month"
          : "today"
        : "menu"
      : ownerWord || (!shortcut && !direct && state.ownerPage ? menu.choice(input) : undefined);
    if (owner && ["المبيعات", "مبيعات", "التحصيل", "تحصيل", "قداش حصلنا"].includes(input)) action = "month";
    if (owner && action === "image") action = state.ownerPeriod || "month";
    if (
      !owner &&
      action &&
      [
        "week",
        "lastWeek",
        "lastMonth",
        "six",
        "year",
        "periods",
        "previous",
        "finance",
        "gross",
        "manage",
        "attention",
      ].includes(action)
    )
      return reply(unavailable);
    if (action === "all") {
      return show({ step: "home" }, ["*كل التقارير*", lines(items), "00 للقائمة البسيطة"].join("\n\n"));
    }
    if (action === "debt" || action === "profit") {
      if (!keys.has(action === "debt" ? "receivables" : "customer_group_profit")) return reply(unavailable);
      if (save) await clearCenter(phone);
      return { legacy: action === "debt" ? "2" : "9" };
    }
    if (action === "reps") {
      if (!keys.has("reps_center")) return reply(unavailable);
      shortcut = "best";
      state = { step: "home", key: "reps_center", ids: allowed("reps_center").map((c) => c.branch_id) };
    } else if (action) {
      const header = greeting ? "وعليكم السلام يا " + user.name : "مرحبتين يا " + user.name;
      const bottom =
        "اضغط على الزر أو اكتب رقم التقرير" + (healthAdmin(user, phone) ? "\n📡 اكتب فحص الفروع" : "");
      const ownerState: State = { step: "home", ownerPage: true, ownerPeriod: state.ownerPeriod };
      const controls = save
        ? {
            quickMenu: owner
              ? managementButtons(keys, greeting ? "menu" : action)
              : ownerButtons(keys, action),
          }
        : {};
      if (owner) {
        const prompts: Record<string, string> = {
          manage: "شن يحتاج متابعة · المندوبين · فحص الفروع",
          periods: "آخر 6 شهور · من أول السنة · فترات سابقة",
          previous: "الأسبوع اللي فات · الشهر اللي فات · مبيعات اليوم",
        };
        if (prompts[action])
          return { ...(await show(ownerState, prompts[action] + "\n\n00 للرئيسية")), ...controls };
        if (action === "finance" || action === "attention" || action === "gross") {
          const access: Record<string, string[]> = {};
          for (const c of commands) {
            if (!canRunCommand(user, c) || !branchOptions.some((b) => b.id === c.branch_id)) continue;
            const ids = (access[c.report_key] ??= []);
            if (!ids.includes(c.branch_id)) ids.push(c.branch_id);
          }
          if (!Object.keys(access).length || (action === "gross" && !access.customer_group_profit))
            return reply(unavailable);
          try {
            assertAccess();
            const text = await ownerFinance(access, action === "gross" ? "profit" : action, today);
            return { ...(await show(ownerState, text + "\n\n00 للرئيسية")), ...controls };
          } catch {
            return { ...(await show(ownerState, "تعذر تجهيز التقرير. جرّب بعد شوية.")), ...controls };
          }
        }
        if (
          action === "month" ||
          action === "week" ||
          action === "branches" ||
          action === "lastWeek" ||
          action === "lastMonth" ||
          action === "six" ||
          action === "year"
        ) {
          if (!salesIds.length) return reply(unavailable);
          try {
            assertAccess();
            const report = await periodReport(salesIds, action, today);
            const text = [greeting ? header : "", ...report.summary, "00 للرئيسية"]
              .filter(Boolean)
              .join("\n\n");
            return {
              ...(await show({ ...ownerState, ownerPeriod: action }, text)),
              reportKey: "sales_center",
              branch: "holding",
              source: report.source,
              ...controls,
              ...(save ? { imageReport: report } : {}),
            };
          } catch {
            return {
              ...(await show(ownerState, "تعذر تجهيز التقرير. جرّب بعد شوية.\n00 للرئيسية")),
              ...controls,
            };
          }
        }
      }
      if (action === "menu" || action === "more" || action === "team") {
        const fallback =
          action === "more"
            ? "اكتب «الديون» أو «الأرباح» أو «الفروع والمندوبين»."
            : action === "team"
              ? "اكتب «الفروع» أو «المندوبين» أو 00 للرئيسية."
              : [header, menu.text, bottom].join("\n\n");
        return { ...(await show(ownerState, fallback)), ...controls };
      }
      if (!salesIds.length) return reply(unavailable);
      const when = action === "image" ? state.ownerPeriod || "today" : action;
      ownerState.ownerPeriod = when;
      const range = period(when === "month" ? 3 : when === "yesterday" ? 1 : 0, today);
      try {
        assertAccess();
        const report = await centerSales(salesIds, range.from, range.to);
        const saved = await persist(ownerState);
        const title = when === "month" ? "من أول الشهر" : when === "yesterday" ? "أمس" : "اليوم";
        const text = [
          greeting ? header : "",
          "*" + title + "*  ·  " + range.to,
          ...report.summary.filter((line) => line.startsWith("بيانات جزئية")),
          ownerSummary(report, when),
          saved ? menu.text : "تعذر حفظ القائمة. اكتب اسم التقرير.",
          saved ? bottom : "",
        ]
          .filter(Boolean)
          .join("\n\n");
        return {
          ...reply(text),
          reportKey: "sales_center",
          branch: "holding",
          source: report.source,
          ...controls,
          ...(save ? { imageReport: report } : {}),
        };
      } catch {
        return show(ownerState, ["تعذر تجهيز التقرير. جرّب بعد شوية.", menu.text, bottom].join("\n\n"));
      }
    } else if (state.ownerPage && !shortcut && !direct && /^\d+$/.test(input)) {
      return reply("اختار رقم من القائمة\n\n" + menu.text);
    }
  } else if (state.ownerPage) {
    if (save) await clearCenter(phone);
    return reply(expired);
  }
  const previousKey = state.key;
  const remembered = state.ids?.filter((id) => allowed(previousKey).some((c) => c.branch_id === id));
  const names = (ids: string[]) =>
    branchOptions
      .filter((b) => ids.includes(b.id))
      .map((b) => b.label)
      .join("، ");
  const home = async () => {
    let intro = "";
    if (save && input.startsWith("السلام") && user.branch_id === "holding" && salesIds.length) {
      try {
        const { data } = await db
          .from("whatsapp_report_users")
          .select("greet_summary")
          .eq("phone", phone)
          .maybeSingle();
        if (data?.greet_summary) {
          assertAccess();
          const report = await executive(salesIds, repScope(salesIds), today);
          intro = [report.title, report.branch, ...report.summary, ""].join("\n");
        }
      } catch {
        intro = "تعذر تحميل الملخص التلقائي.\n";
      }
    }
    return show(
      { step: "home", ids: remembered, key: state.key, range: state.range, preset: state.preset },
      [
        "قرارة 365 | مرحبتين بيك يا " + user.name,
        intro,
        lines(items),
        mayCheck(user, phone, healthScope(user, commands), "quick") ? "📡 فحص الفروع · آخر حركة" : "",
        "اختار رقم القسم خلال 15 دقيقة.",
        "00 الرئيسية · 99 رجوع · «مساعدة» للأوامر القديمة",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  };
  if (back && (state.step === "scope" || state.step === "topDebts") && state.section) {
    const parent = items.find((i) => i.id === state.section && i.action === "section");
    if (parent)
      return show(
        { step: "section", section: parent.id },
        parent.label + "\n" + lines(choices.get(parent.id)!) + nav,
      );
  }
  if (shortcut === "home" || (back && ["home", "scope", "section", "favorites"].includes(state.step)))
    return home();
  if (!shortcut && !direct && state.step === "topDebts") {
    const branch = debtBranches.find(b => b.number === input && state.ids?.includes(b.id));
    if (!branch) return debtBranches.length ? chooseDebtBranch() : reply(unavailable);
    const permission = commands.find(c => c.branch_id === branch.id &&
      c.report_key === "customer_group_collections" && canRunCommand(user, c));
    if (!permission || !user.id) return reply(unavailable);
    state = { step:"debtMinimum", debt:{ userId:user.id, branch:branch.id, phrase:permission.phrase, replies:[] } };
    return minimumMenu(state, branch.label);
  }
  if (!shortcut && !direct && state.step === "debtMinimum") {
    const debt = state.debt;
    const branch = debtBranches.find(b => b.id === debt?.branch);
    if (!branch || !debt || debt.userId !== user.id || !commands.some(c => c.branch_id === branch.id &&
      c.report_key === "customer_group_collections" && c.phrase === debt.phrase && canRunCommand(user,c)))
      return reply(unavailable);
    if (back) return chooseDebtBranch();
    const minimum = custom ? Number(custom[1]) : [0,1000,5000,10000,50000][Number(input)-1];
    if (minimum === undefined) return minimumMenu(state, branch.label);
    return { legacy: "أعلى 20 مديونية " + branch.label, actual: { minimum, branch: branch.id } };
  }
  let replay = false;
  if (!shortcut && !direct && ["home", "section"].includes(state.step)) {
    const entry =
      state.step === "home"
        ? items.find((i) => i.id === input)
        : choices.get(state.section || "")?.find((i) => i.id === input);
    if (!entry) return home();
    if (entry.action === "section")
      return show(
        { ...state, step: "section", section: entry.id },
        entry.label + "\n" + lines(choices.get(entry.id)!) + nav,
      );
    if (entry.action === "topDebts") return debtBranches.length ? chooseDebtBranch() : reply(unavailable);
    if (entry.action === "catalog")
      return reply(
        "للكتالوجات عبر اتصال QR اكتب «كتالوج» واسم الفرع، مثلاً «كتالوج السبعة» أو «كتالوج انباك أبيض»." +
          nav,
      );
    if (/^\d+$/.test(entry.action)) {
      if (save) await clearCenter(phone);
      return { legacy: entry.action };
    }
    shortcut = entry.action;
  }
  if (shortcut === "favorites" || (!shortcut && !direct && state.step === "favorites")) {
    if (!save) return reply("المفضلة متاحة في المحادثة.");
    try {
      if (/^حذف [1-8]$/.test(input)) await removeFavorite(phone, Number(input.at(-1)));
      const list = await readFavorites(phone);
      const permitted = list.filter(
        (row) =>
          row.state.ids?.length &&
          row.state.ids.every((id) => allowed(row.state.key).some((c) => c.branch_id === id)),
      );
      const selected = permitted.find((row) => String(row.slot) === input && !shortcut);
      if (!selected)
        return show(
          { step: "favorites" },
          [
            "⭐ تقاريري المفضلة",
            ...permitted.map((r) => r.slot + ". " + r.label),
            ...list.filter((r) => !permitted.includes(r)).map((r) => r.slot + ". غير متاح حالياً"),
            list.length
              ? "اختار رقم أو اكتب «حذف 1» لإزالة أول خانة."
              : "بعد ملخص المركز اكتب 33 لحفظ التقرير.",
            nav,
          ].join("\n"),
        );
      state = { ...selected.state, step: "result", detail: undefined };
      replay = true;
    } catch {
      return reply("تعذر فتح المفضلة. راجع إعدادات الخدمة." + nav);
    }
  }
  const opening = Boolean(shortcut || direct);
  if (opening) {
    const reps = direct ? direct.report_key === "reps_center" : ["reps", "best"].includes(shortcut || "");
    const key = reps ? "reps_center" : "sales_center";
    const reuse =
      !direct && remembered?.length && remembered.every((id) => allowed(key).some((c) => c.branch_id === id));
    state = {
      step: "scope",
      key,
      section: state.step === "section" ? state.section : undefined,
      shortcut,
      brief: shortcut === "brief",
      ids: reuse ? remembered : undefined,
      range: reuse ? state.range : undefined,
      preset: reuse ? state.preset : undefined,
    };
  }
  const grants = allowed(state.key);
  const reps = state.key === "reps_center";
  const branches = branchOptions.filter((b) => grants.some((c) => c.branch_id === b.id));
  if (!branches.length) return reply(unavailable);
  if (direct && !canRunCommand(user, direct)) return reply(unavailable);
  const scopes = new Map<string, { label: string; ids: string[] }>();
  for (const b of branches) scopes.set(b.number, { label: b.label, ids: [b.id] });
  if (branches.length > 1)
    scopes.set("8", { label: "كل الفروع المسموحة ليك", ids: branches.map((b) => b.id) });
  for (const r of regionOptions)
    if (r.ids.every((id) => branches.some((b) => b.id === id)))
      scopes.set(r.number, { label: r.label, ids: [...r.ids] });
  const scopeMenu = () =>
    show(
      {
        step: "scope",
        key: state.key,
        section: state.section,
        brief: state.brief,
        shortcut: state.shortcut,
        range: state.range,
        preset: state.preset,
      },
      ["اختار الفرع أو المنطقة", ...Array.from(scopes, ([n, b]) => n + ". " + b.label), nav].join("\n"),
    );
  if (input === "تغيير الفرع" || (back && state.step === "period")) return scopeMenu();
  const dates = () =>
    show(
      {
        step: "period",
        key: state.key,
        section: state.section,
        ids: state.ids,
        shortcut: ["items", "buyers", "returns", "receipts"].includes(state.shortcut || "")
          ? state.shortcut
          : undefined,
      },
      "📍 " +
        names(state.ids || []) +
        "\n" +
        (reps
          ? "1. الشهر الحالي\n2. الشهر اللي فات\nأو اكتب شهر بالشكل " + last.slice(0, 7)
          : "1. اليوم\n2. أمس\n3. الأسبوع الحالي\n4. الشهر الحالي\n5. الشهر اللي فات\n6. السنة الحالية\n7. فترة مخصصة") +
        nav,
    );
  const metricMenu = () =>
    show(
      { ...state, step: "metric", detail: undefined },
      "📍 " +
        names(state.ids || []) +
        " · " +
        state.range?.from.slice(0, 7) +
        "\nرتب المندوبين حسب\n1. المبيعات\n2. الأرباح\n3. التحصيل\n4. النمو\n5. العملاء\n6. العملاء الجدد" +
        nav,
    );
  if (state.step === "scope") {
    const ids = direct
      ? [direct.branch_id]
      : opening
        ? state.brief
          ? salesIds
          : state.ids || (branches.length === 1 ? [branches[0].id] : undefined)
        : scopes.get(input)?.ids;
    if (!ids) return scopeMenu();
    state.ids = ids;
    if (state.brief) state.preset = "1";
    else if (state.shortcut === "yesterday") state.preset = "2";
    else if (state.shortcut === "last") state.preset = "5";
    else if (state.shortcut === "best") {
      state.preset = "4";
      state.metric = "sales";
    } else if (!state.range) return dates();
    else if (reps) {
      const validMonth = monthRange(state.range.from.slice(0, 7), today);
      if (validMonth.from !== state.range.from || validMonth.to !== state.range.to) return dates();
      return metricMenu();
    }
  }
  const ids = state.ids;
  if (!ids?.length || ids.some((id) => !grants.some((c) => c.branch_id === id))) return reply(unavailable);
  if (input === "تغيير الفتره") return dates();
  if (back) {
    if (state.brief) return home();
    if (state.step === "result" && reps && !state.detail) return metricMenu();
    if (!state.detail) return dates();
    state.detail = undefined;
  } else if (state.step === "period" || state.step === "dates") {
    if (reps) {
      const month = input === "1" ? today.slice(0, 7) : input === "2" ? last.slice(0, 7) : input;
      try {
        const { from, to } = monthRange(month, today);
        state.range = { from, to };
        state.preset = input === "1" ? "4" : input === "2" ? "5" : undefined;
      } catch {
        return dates();
      }
      return metricMenu();
    }
    if (input === "7" || state.step === "dates") {
      const [from, to] = input.split(" ");
      const valid = (s: string) =>
        /^20\d\d-\d\d-\d\d$/.test(s) &&
        Number.isFinite(Date.parse(s)) &&
        new Date(s).toISOString().slice(0, 10) === s;
      if (
        !valid(from) ||
        !valid(to) ||
        from > to ||
        to > today ||
        Date.parse(to) - Date.parse(from) > 366 * 86400000
      )
        return show(
          { ...state, step: "dates" },
          "اكتب تاريخ البداية والنهاية خلال سنة، مثلاً\n" + last + " " + today + nav,
        );
      state.range = { from, to };
    } else if (/^[1-6]$/.test(input)) state.preset = input;
    else return dates();
  } else if (state.step === "metric") {
    state.metric = metrics[Number(input) - 1];
    if (!state.metric) return metricMenu();
  } else if (state.step === "result" && !replay) {
    if (input === "حفظ") {
      if (state.detail) return reply("ارجع للترتيب واحفظه، لأن ترتيب المندوب يتغير." + nav);
      const title = state.brief
        ? "ملخص اليوم"
        : reps
          ? "المندوبون حسب " +
            ["المبيعات", "الأرباح", "التحصيل", "النمو", "العملاء", "العملاء الجدد"][
              metrics.indexOf(state.metric || "sales")
            ]
          : salesView(state.shortcut)?.label || "المبيعات";
      const when = state.preset
        ? ["", "اليوم", "أمس", "هذا الأسبوع", "هذا الشهر", "الشهر اللي فات", "هذه السنة"][
            Number(state.preset)
          ]
        : state.range?.from + " – " + state.range?.to;
      try {
        return reply((await saveFavorite(phone, state, [title, names(ids), when].join(" · "))) + nav);
      } catch {
        return reply("تعذر حفظ المفضلة." + nav);
      }
    }
    if (reps && /^مندوب [1-9]\d{0,3}$/.test(input)) state.detail = Number(input.split(" ")[1]);
    else if (!["pdf", "excel", "اكسل", "تحديث"].includes(input)) {
      if (save) await clearCenter(phone);
      return null;
    }
  }
  if (state.preset) state.range = presetRange(state.preset);
  if (!state.range || !state.key) return reply(expired);
  const { from, to } = state.range;
  const format: "pdf" | "excel" | null =
    input === "pdf" ? "pdf" : ["excel", "اكسل"].includes(input) ? "excel" : null;
  const repIds = state.brief ? repScope(ids) : [];
  let report;
  try {
    assertAccess();
    report = state.brief
      ? await executive(ids, repIds, today)
      : reps
        ? await centerReps(ids, from, to, state.metric || "sales", state.detail)
        : await centerSales(ids, from, to);
  } catch (error) {
    return reply(
      error instanceof Error && error.message === "رقم المندوب غير متاح."
        ? "رقم المندوب مش موجود في الترتيب. اختار رقم من القائمة."
        : "تعذر التحقق من بيانات التقرير. جرّب فرع واحد أو راجع اتصال الفروع وصلاحيات القراءة." + nav,
    );
  }
  const view = !reps && !state.brief ? salesView(state.shortcut) : null;
  if (view)
    report = {
      ...report,
      title: view.label,
      summary: [
        ...view.describe(report),
        ...report.summary.filter((line) => line.startsWith("بيانات جزئية")),
      ],
    };
  const permissions = [
    ...ids.map((id) => grants.find((c) => c.branch_id === id)!.phrase),
    ...repIds.map((id) => allowed("reps_center").find((c) => c.branch_id === id)!.phrase),
  ];
  const saved = await persist({ ...state, step: "result" });
  const text = [
    "*" + report.title + "*",
    report.branch,
    report.period,
    ...report.summary.map((line) =>
      line.startsWith("تنبيه") || line.startsWith("للمتابعة") || line.startsWith("بيانات جزئية")
        ? "⚠️ " + line
        : line,
    ),
    ...(!reps && !view ? branchBars(report) : []),
    "وقت التجهيز " +
      new Intl.DateTimeFormat("ar-LY", { timeZone: "Africa/Tripoli", timeStyle: "short" }).format(new Date()),
    saved
      ? [
          reps && !state.detail ? "للبطاقة اكتب «مندوب 1» حسب الترتيب المحدّث." : "",
          "55 PDF · 44 Excel · 22 تحديث" + (state.detail ? "" : " · 33 حفظ"),
          "88 الفرع · 77 الفترة" + nav,
        ]
          .filter(Boolean)
          .join("\n")
      : "تعذر حفظ الجلسة.",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    status: "success" as const,
    userName: user.name,
    branch: ids.length === 1 ? ids[0] : "holding",
    reportKey: state.key,
    source: report.source,
    text,
    retryCommand: permissions[0],
    ...(format ? { document: { ...report, formats: [format], retryPermissions: permissions } } : {}),
  };
}
