import "server-only";
import { branchlessReportRequest, canRunCommand } from "@/lib/whatsapp-report-policy";
import { branchOptions, branchChoice, branchDetailRequest, isBranchDetailMenu, branchMenu, toWesternDigits } from "@/lib/whatsapp-branch-dialogue-policy";
import { beginBranchDialogue, readBranchDialogue, claimBranchDialogue, finishBranchDialogue, cancelBranchDialogue } from "@/lib/whatsapp-branch-dialogue-store";
import { buildRegionalSummary, canConfirmCompanyCurrency, type BranchOutcome } from "@/lib/whatsapp-regional-report";
import { fetchBranchCompanyCurrency } from "@/lib/erpnext-sales";
import { saveGroupContext } from "@/lib/whatsapp-group-context";
import type { ReportExport } from "@/lib/whatsapp-report-export";

type User = { name: string; enabled: boolean; branch_id: string; allowed_commands: string[] };
type Command = { phrase: string; report_key: string; branch_id: string; enabled: boolean };
type GroupContext = { branch_id: string; from_date: string; as_of: string; groups: { group: string; currency: string }[] };
type BranchResult = { text: string; source: string; document: ReportExport; interactionContext?: GroupContext };
type Runner = (reportKey: string, branchId: string, requestText: string) => Promise<BranchResult | null>;

function allowedCommand(user: User, commands: Command[], reportKey: string, branchId: string) {
  const branch = reportKey === "branch_comparison" ? "holding" : branchId;
  return commands.find(command => command.report_key === reportKey && command.branch_id === branch && canRunCommand(user, command)) || null;
}
const labels = new Map<string, string>(branchOptions.map(option => [option.id, option.label]));
const help = (user: User, text: string) => ({ status: "success" as const, userName: user.name,
  reportKey: "help", branch: null, source: null, text });

async function singleResult(sender: string, user: User, command: Command, branchId: string,
  requestText: string, run: Runner, saveInteraction: boolean) {
  const result = await run(command.report_key, branchId, requestText);
  if (!result) throw new Error("نوع التقرير غير مدعوم.");
  let text = result.text;
  if (result.interactionContext && saveInteraction) {
    let saved = false;
    try { saved = await saveGroupContext({ sender, command_phrase: command.phrase, ...result.interactionContext }); } catch { /* continue with the report */ }
    text += saved ? "\nللتفاصيل أرسل «تفاصيل 1»، ولمقارنة مجموعة أرسل «قارن 1»، أو «قارن بالشهر الماضي» لكل المجموعات. الجلسة متاحة 30 دقيقة." :
      "\nتعذر تفعيل تفاعل المجموعات لهذا التقرير. حاول لاحقًا.";
  } else if (command.report_key !== "customer_group_collections")
    text += "\nالأرقام معروضة بدون كسور بحذف الجزء العشري؛ القيم الأصلية محفوظة في النظام.";
  return { status: "success" as const, userName: user.name, reportKey: command.report_key,
    branch: branchId, source: result.source, text, document: result.document, retryCommand: command.phrase };
}

export async function handleBranchDialogue(sender: string, phrase: string, user: User, commands: Command[],
  saveInteraction: boolean, run: Runner) {
  const normalized = toWesternDigits(phrase);
  const cancelled = ["إلغاء", "الغاء"].includes(phrase.trim());
  const choice = branchChoice(normalized);
  const detail = branchDetailRequest(phrase);
  const detailsMenu = isBranchDetailMenu(phrase);
  let session = null;
  if (saveInteraction && (cancelled || choice || detail || detailsMenu)) {
    try { session = await readBranchDialogue(sender); }
    catch { return help(user, "تعذر قراءة قائمة الفروع. حاول لاحقًا."); }
  }
  if (cancelled) {
    if (saveInteraction) try { await cancelBranchDialogue(sender); } catch { return help(user, "تعذر إلغاء القائمة. حاول لاحقًا."); }
    return help(user, "أُلغي اختيار الفرع. أرسل رقم التقرير من جديد.");
  }
  if (detailsMenu) {
    if (!session || session.state !== "ready") return help(user, "للمجموعات أرسل «تفاصيل 1»، ولتفاصيل الفروع أرسل رقم التقرير واختر المدينة أولًا.");
    const names = branchOptions.filter(option => session.branch_ids.includes(option.id) && allowedCommand(user, commands, session!.report_key, option.id));
    return help(user, names.length ? "اختر الفرع بكتابة أحد الأوامر:\n" + names.map(option => `• تفاصيل ${option.label}`).join("\n") :
      "لا توجد فروع متاحة لك في التقرير الأخير.");
  }
  if (detail) {
    if (!session || session.state !== "ready") return help(user, "لا يوجد تقرير مجمّع نشط. أرسل رقم التقرير واختر المدينة أولًا.");
    if (!session.branch_ids.includes(detail.id)) return help(user, "هذا الفرع ليس ضمن التقرير المجمّع الأخير.");
    const permission = allowedCommand(user, commands, session.report_key, detail.id);
    if (!permission) return { status: "denied" as const, userName: user.name, reportKey: session.report_key,
      branch: detail.id, source: null, text: "" };
    try { return await singleResult(sender, user, permission, detail.id, session.request_text, run, saveInteraction); }
    catch { return help(user, `تعذر جلب تفاصيل ${detail.label}. حاول لاحقًا.`); }
  }
  if (choice && session?.state === "processing") return help(user, "جارٍ إعداد التقرير السابق. انتظر قليلًا أو أرسل «إلغاء».");
  if (choice && session?.state === "pending") {
    const permissions = choice.ids.map(id => allowedCommand(user, commands, session!.report_key, id));
    if (permissions.some(command => !command)) return help(user, "هذا الاختيار غير متاح ضمن صلاحياتك. اختر رقمًا من القائمة.");
    try {
      if (!await claimBranchDialogue(session)) return help(user, "هذا الاختيار قيد المعالجة أو انتهت صلاحيته. أرسل رقم التقرير من جديد.");
      if (choice.ids.length === 1) {
        const result = await singleResult(sender, user, permissions[0]!, choice.ids[0], session.request_text, run, saveInteraction);
        try { await finishBranchDialogue(session, null); } catch { /* selection expires */ }
        return result;
      }
      const outcomes: BranchOutcome[] = [];
      for (const id of choice.ids) {
        try {
          const result = await run(session.report_key, id, session.request_text);
          if (!result) throw new Error("unsupported");
          const currency = canConfirmCompanyCurrency(session.report_key, result.source, result.document) ?
            await fetchBranchCompanyCurrency(id) : null;
          outcomes.push({ id, label: labels.get(id) || id, document: result.document, currency, source: result.source });
        } catch { outcomes.push({ id, label: labels.get(id) || id, document: null, currency: null, source: null }); }
      }
      const reportLabel = branchlessReportRequest(session.request_text)?.label || "التقرير";
      const required = [...new Set(permissions.map(command => command!.phrase))];
      const region = buildRegionalSummary(`${reportLabel} — ${choice.label}`, session.report_key, outcomes, required);
      let saved = false;
      try { saved = await finishBranchDialogue(session, choice.ids); } catch { /* report still sent */ }
      region.text += saved ? "\nأرسل «تفصيل» لاختيار فرع، أو مثلًا «تفاصيل السبعة». الجلسة متاحة 15 دقيقة." :
        "\nتعذر تفعيل تفاصيل الفروع؛ أعد طلب التقرير للمتابعة.";
      return { status: "success" as const, userName: user.name, reportKey: session.report_key,
        branch: "holding", source: region.source, text: region.text, document: region.document, retryCommand: required[0] };
    } catch {
      try { await finishBranchDialogue(session, null); } catch { /* expires automatically */ }
      return help(user, "تعذر تجهيز التقرير. أرسل رقم التقرير من جديد أو حاول لاحقًا.");
    }
  }
  if (choice && (normalized === "11" || normalized === "12"))
    return help(user, "أرسل رقم التقرير أولًا، ثم اختر المنطقة من القائمة.");
  const request = branchlessReportRequest(phrase);
  if (!request) return null;
  const allowed = branchOptions.filter(option => allowedCommand(user, commands, request.key, option.id)).map(option => option.id);
  if (!allowed.length) return { status: "denied" as const, userName: user.name, reportKey: request.key, branch: null, source: null, text: "" };
  if (saveInteraction) {
    try { await beginBranchDialogue(sender, request.key, phrase); }
    catch { return help(user, "تعذر بدء قائمة الفروع. حاول لاحقًا."); }
  }
  return help(user, branchMenu(allowed, request.label));
}
