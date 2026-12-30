import "server-only";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { customerTrialRecipient } from "./whatsapp-owner";
import { qrStatus, sendManagerPreview } from "./whatsapp-qr-runtime";
import { localPlan, managerReport, plan, type Snapshot } from "./whatsapp-manager-plan";
import { prepareManagerReport } from "./whatsapp-manager-schedule";
import { serializeReport } from "./whatsapp-report-queue";

type Db = ReturnType<typeof createAdminClient>;
const table = "whatsapp_manager_trial";
const day = "2026-12-31";
const cutoff = Date.parse(day + "T04:30:00+02:00");
const iso = () => new Date().toISOString();
const boot = randomUUID();
const enabled = () => process.env.RENDER_EXTERNAL_HOSTNAME === "qararah-hr.onrender.com" &&
  process.env.WHATSAPP_MANAGER_DEBT !== "true" && process.env.WHATSAPP_QR_ALLOWED === "true" &&
  (process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED === "true" || process.env.WHATSAPP_ALLOW_ELEVATED_ERP_PILOT === "true") &&
  localPlan(new Date()).day === day;

// No caller-controlled phone, no fallback to a branch manager or to owner mode.
async function recipient(db: Db) {
  if (!enabled() || qrStatus().status !== "connected") return;
  const settings = await db.from("whatsapp_report_settings").select("provider,enabled").eq("id",true).single();
  if (settings.error || !settings.data.enabled || settings.data.provider !== "qr") return;
  const users = await db.from("whatsapp_report_users").select("id,phone").eq("enabled",true)
    .eq("branch_id","holding").eq("simplified_reports",true).eq("owner_mode",false);
  if (users.error) return;
  return users.data.find(u=>u.phone.endsWith("4894") && customerTrialRecipient(u.phone,u.id))?.phone as string | undefined;
}

export async function trialPdf(db: Db, phone: string, phrase: string) {
  const match = /^pdf(?: ([1-9]))?$/i.exec(phrase);
  if (!match || await recipient(db) !== phone) return;
  let query = db.from(table).select("seq,snapshot").eq("state","sent").eq("ending","4894");
  if (match[1]) query = query.eq("seq",Number(match[1]));
  const {data,error} = await query.order("seq",{ascending:false}).limit(1).maybeSingle();
  if (error || !data) return;
  const s: Snapshot = data.snapshot;
  const slot = plan[data.seq-1];
  if (!slot || !s?.rows.length || s.day !== day || s.unit !== slot[0]) return;
  return {report: managerReport(slot,s,"Belga").pdf, allowed: async () => await recipient(db) === phone};
}

function memory(file: string) {
  try { return Number(readFileSync("/sys/fs/cgroup/"+file,"utf8").trim()) || 0; }
  catch { return 0; }
}
function sample() {
  const rss = process.memoryUsage.rss();
  const current = memory("memory.current") || memory("memory/memory.usage_in_bytes");
  return {rss, current, bytes: current || rss};
}
const monitor = { peak: 0, offline: 0 };
export async function runTrialSlot(db: Db, seq: number, attempts: number, due: number) {
  const slot = plan[seq-1];
  const phone = await recipient(db);
  if (!slot || !phone || Date.now() < due || Date.now() >= Math.min(cutoff,due+900000)) return;
  const change = (state:string, patch:Record<string,unknown>) =>
    db.from(table).update(patch).eq("seq",seq).eq("state",state).eq("attempts",attempts+1).select("seq").maybeSingle();
  const claim = await db.from(table).update({state:"preparing",started_at:iso(),attempts:attempts+1,
    unit:slot[0],ending:phone.slice(-4),stage:"erp"}).eq("seq",seq).eq("attempts",attempts)
    .eq("state","pending").select("seq").maybeSingle();
  if (claim.error || !claim.data) return;
  const before = sample(), start = Date.now();
  let peak = before.bytes, stage = "prepare", sending = false;
  const measure = () => {peak = Math.max(peak,sample().bytes); monitor.peak = Math.max(monitor.peak,peak);};
  const ticker = setInterval(measure,150);
  const metrics = () => {
    const after = sample();
    measure();
    return {before,after,boot,elapsed:Date.now()-start,connected:qrStatus().lastConnectedAt,
      ...monitor,slotPeak:peak,kernelPeak:memory("memory.peak") || memory("memory/memory.max_usage_in_bytes"),
      rssMax:process.resourceUsage().maxRSS*1024};
  };
  try {
    const {data,caption,image}=await prepareManagerReport(slot,day,"Belga",async()=>{
      const parts=await db.from(table).select("snapshot").eq("state","sent").lt("seq",9);
      if (parts.error) throw Error("parts");
      return parts.data.map(p=>p.snapshot as Snapshot);
    });
    stage="verify";
    if (await recipient(db)!==phone || Date.now() >= Math.min(cutoff,due+900000)) throw Error("expired");
    const ready=await change("preparing",{state:"sending",snapshot:data,stage:"send",sending_at:iso(),metrics:metrics()});
    if (ready.error || !ready.data) return;
    sending=true;
    const sendStart=Date.now();
    await sendManagerPreview(phone,caption,image,async()=>{
      const receipt=await db.from(table).update({delivered_at:iso()}).eq("seq",seq).in("state",["sending","sent","unknown"]);
      if (receipt.error) throw Error("receipt");
    });
    const sent=await change("sending",{state:"sent",stage:"complete",sent_at:iso(),
      metrics:{...metrics(),imageBytes:image?.length??0,sendMs:Date.now()-sendStart}});
    if (sent.error) throw Error("confirmation");
  } catch {
    // Reattempt only before handing anything to WhatsApp. An uncertain send blocks the queue.
    await change(sending?"sending":"preparing",{state:sending?"unknown":attempts<2?"pending":"failed",stage,metrics:metrics()});
  } finally { clearInterval(ticker); }
}

export function startTrial() {
  const holder=globalThis as typeof globalThis & {debtTrialStarted?:boolean};
  if (holder.debtTrialStarted || !enabled() || Date.now()>=cutoff) return;
  holder.debtTrialStarted=true;
  const db=createAdminClient();
  let monitoring=false;
  const observe=setInterval(()=>{
    if (!monitoring) return;
    monitor.peak=Math.max(monitor.peak,sample().bytes);
    if(qrStatus().status!=="connected") monitor.offline++;
  },1000);
  observe.unref();
  async function tick() {
    let delay=5000;
    try {
      if(!enabled() || Date.now()>=cutoff) {clearInterval(observe);return;}
      const rows=await db.from(table).select("seq,due_at,state,attempts").order("seq");
      if(!rows.error && rows.data.length===9){
        monitoring=true;
        const first=Date.parse(rows.data[0].due_at);
        const next=rows.data.find(r=>r.state!=="sent");
        if(!next || ["failed","unknown","cancelled"].includes(next.state)) {clearInterval(observe);return;}
        const due=first+(next.seq-1)*900000;
        if(Date.parse(next.due_at)!==due || Date.now()>=due+900000) {clearInterval(observe);return;}
        if(due>Date.now()) delay=Math.min(30000,Math.max(200,due-Date.now()));
        else if(next.state==="pending" && qrStatus().status==="connected"){
          await serializeReport(()=>runTrialSlot(db,next.seq,next.attempts,due));
          delay=10000;
        }
      }
    } catch {console.error("Debt trial polling unavailable");}
    setTimeout(tick,delay).unref();
  }
  void tick();
}

