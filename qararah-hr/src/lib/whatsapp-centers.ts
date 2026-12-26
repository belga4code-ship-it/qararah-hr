import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { centerInput, starts, isCenterInput } from "@/lib/whatsapp-center-input";
import { canRunCommand, helpMenu, isHelpCommand } from "@/lib/whatsapp-report-policy";
import { branchOptions, regionOptions } from "@/lib/whatsapp-branch-dialogue-policy";
import { cancelBranchDialogue } from "@/lib/whatsapp-branch-dialogue-store";
import { period, shift, type Range } from "@/lib/sales-command";
import { monthRange } from "@/lib/rep-performance";
import { tripoliDate } from "@/lib/qararah-exchange";
import { centerSales } from "@/lib/whatsapp-center-sales";
import { centerReps } from "@/lib/whatsapp-center-reps";

type Command = Parameters<typeof helpMenu>[1][number];
type User = Parameters<typeof helpMenu>[0] & { name: string };
const metrics = ["sales", "profit", "collections", "growth", "customers", "fresh"] as const;
type State = {
  step: "home" | "scope" | "period" | "metric" | "result" | "dates";
  key?: "sales_center" | "reps_center";
  ids?: string[];
  range?: Range;
  metric?: (typeof metrics)[number];
  detail?: number;
  shortcut?: string;
};
const nav = "\n«رجوع» للخطوة السابقة · «خروج» للأوامر القديمة";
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
  const input = centerInput(phrase);
  const shortcut = starts.get(input);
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
  const db = createAdminClient();
  const oldMenu = () => helpMenu(user, commands);
  if (!shortcut && !direct && (!isCenterInput(phrase) || isHelpCommand(phrase))) {
    if (save) await clearCenter(phone);
    return null;
  }
  let state: State = { step: "home" };
  if (!shortcut && !direct) {
    if (!save) return null;
    const { data, error } = await db
      .from(table)
      .select("state")
      .eq("phone", phone)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (error || !data)
      return ["رجوع", "pdf", "excel", "اكسل", "خروج"].includes(input) ? reply(expired) : null;
    state = data.state;
    if (["خروج", "الغاء"].includes(input) || (input === "3" && state.step === "home")) {
      await clearCenter(phone);
      return reply(oldMenu());
    }
  } else if (save) await cancelBranchDialogue(phone);
  const persist = async (s: State) => {
    if (!save) return true;
    const { error } = await db
      .from(table)
      .upsert({ phone, state: s, expires_at: new Date(Date.now() + 900000).toISOString() });
    return !error;
  };
  const show = async (s: State, text: string) =>
    reply((await persist(s)) ? text : "تعذر حفظ القائمة. تقدر تستعمل «مساعدة» للتقارير القديمة.");
  const home = () =>
    show(
      { step: "home" },
      [
        "قرارة 365 | مرحبتين بيك",
        allowed("sales_center").length ? "1. مركز قيادة المبيعات" : "",
        allowed("reps_center").length ? "2. أداء المندوبين" : "",
        "3. التقارير والأوامر القديمة",
        "اختار رقم القسم. القائمة تنتهي بعد 15 دقيقة.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  if (shortcut === "home") return home();
  const back = input === "رجوع";
  if (back && ["home", "scope"].includes(state.step)) return home();
  const opening = Boolean(shortcut || direct || state.step === "home");
  if (opening) {
    if (!shortcut && !direct && !["1", "2"].includes(input)) return home();
    const reps = direct
      ? direct.report_key === "reps_center"
      : shortcut
        ? ["reps", "best"].includes(shortcut)
        : input === "2";
    state = { step: "scope", key: reps ? "reps_center" : "sales_center", shortcut };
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
      { step: "scope", key: state.key, shortcut: state.shortcut },
      ["اختار الفرع أو المنطقة", ...Array.from(scopes, ([n, b]) => n + ". " + b.label), nav].join("\n"),
    );
  if (back && state.step === "period") return scopeMenu();
  const today = tripoliDate();
  const last = shift(today.slice(0, 8) + "01", -1);
  const dates = () =>
    show(
      { step: "period", key: state.key, ids: state.ids },
      (reps
        ? "1. الشهر الحالي\n2. الشهر اللي فات\nأو اكتب شهر بالشكل " + last.slice(0, 7)
        : "1. اليوم\n2. أمس\n3. الأسبوع الحالي\n4. الشهر الحالي\n5. الشهر اللي فات\n6. السنة الحالية\n7. فترة مخصصة") +
        nav,
    );
  const metricMenu = () =>
    show(
      { ...state, step: "metric", detail: undefined },
      "رتب المندوبين حسب\n1. المبيعات\n2. الأرباح\n3. التحصيل\n4. النمو\n5. العملاء\n6. العملاء الجدد" + nav,
    );
  if (state.step === "scope") {
    const ids = direct
      ? [direct.branch_id]
      : opening
        ? branches.length === 1
          ? [branches[0].id]
          : undefined
        : scopes.get(input)?.ids;
    if (!ids) {
      return scopeMenu();
    }
    state.ids = ids;
    if (state.shortcut === "last") state.range = { from: last.slice(0, 8) + "01", to: last };
    else if (state.shortcut === "best") {
      state.range = period(3, today);
      state.metric = "sales";
    } else return dates();
  }
  const ids = state.ids;
  if (!ids?.length || ids.some((id) => !grants.some((c) => c.branch_id === id))) return reply(unavailable);
  if (back) {
    if (state.step === "result" && reps && !state.detail) return metricMenu();
    if (!state.detail) return dates();
    state.detail = undefined;
  } else if (state.step === "period" || state.step === "dates") {
    if (reps) {
      const month = input === "1" ? today.slice(0, 7) : input === "2" ? last.slice(0, 7) : input;
      try {
        const { from, to } = monthRange(month, today);
        state.range = { from, to };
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
    } else if (input === "5") state.range = { from: last.slice(0, 8) + "01", to: last };
    else if (/^[12346]$/.test(input)) state.range = period(input === "6" ? 4 : Number(input) - 1, today);
    else return dates();
  } else if (state.step === "metric") {
    state.metric = metrics[Number(input) - 1];
    if (!state.metric) return metricMenu();
  } else if (state.step === "result") {
    if (reps && /^مندوب [1-9]\d{0,3}$/.test(input)) state.detail = Number(input.split(" ")[1]);
    else if (!["pdf", "excel", "اكسل"].includes(input)) {
      if (save) await clearCenter(phone);
      return null;
    }
  }
  if (!state.range || !state.key) return reply(expired);
  const { from, to } = state.range;
  const format: "pdf" | "excel" | null =
    input === "pdf" ? "pdf" : ["excel", "اكسل"].includes(input) ? "excel" : null;
  let report;
  try {
    assertAccess();
    report = reps
      ? await centerReps(ids, from, to, state.metric || "sales", state.detail)
      : await centerSales(ids, from, to);
  } catch (error) {
    return reply(
      error instanceof Error && error.message === "رقم المندوب غير متاح."
        ? "رقم المندوب مش موجود في الترتيب. اختار رقم من القائمة."
        : "تعذر التحقق من بيانات التقرير. جرّب فرع واحد أو راجع اتصال الفروع وصلاحيات القراءة." + nav,
    );
  }
  const permissions = ids.map((id) => grants.find((c) => c.branch_id === id)!.phrase);
  const saved = await persist({ ...state, step: "result" });
  const text = [
    report.title,
    report.branch,
    report.period,
    ...report.summary,
    saved
      ? (reps && !state.detail ? "للبطاقة اكتب «مندوب 1» حسب الترتيب المحدّث." : "") +
        "\nللنسخة المحدّثة اكتب PDF أو Excel." +
        nav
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
