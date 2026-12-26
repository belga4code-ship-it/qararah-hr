import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as branches from "../src/lib/whatsapp-branch-dialogue-policy.ts";
import * as sales from "../src/lib/sales-command.ts";
import * as reps from "../src/lib/rep-performance.ts";

function compile(name, mocks) {
  const {outputText} = ts.transpileModule(readFileSync("src/lib/"+name+".ts","utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  const mod={exports:{}};
  new Function("module","exports","require",outputText)(mod,mod.exports,key=>mocks[key]);
  return mod.exports;
}
const base={"@/lib/whatsapp-branch-dialogue-policy":branches};
const input=compile("whatsapp-center-input",base);
function setup(){
  const sessions=new Map(), calls=[];
  const commands=["sales_center","reps_center"].flatMap(report_key=>branches.branchOptions.map(
    ({id})=>({report_key,branch_id:id,phrase:report_key+" "+id,enabled:true})));
  const user={branch_id:"holding",enabled:true,name:"مدير",allowed_commands:commands.map(c=>c.phrase)};
  const db={from:()=>({
    upsert:async row=>{sessions.set(row.phone,structuredClone(row));return {};},
    delete:()=>({eq:(_,phone)=>sessions.delete(phone)}),
    select:()=>({eq:(_,phone)=>({gt:(_,now)=>({maybeSingle:async()=>{
      const row=sessions.get(phone);
      return {data:row?.expires_at>now?structuredClone(row):null};
    }})})})
  })};
  const run=async (...args)=>{calls.push(args);return {summary:["ملخص"],source:"ERPNext"};};
  const api=compile("whatsapp-centers",{...base,"@/lib/whatsapp-center-input":input,
    "@/lib/whatsapp-report-policy":policy,"@/lib/sales-command":sales,"@/lib/rep-performance":reps,
    "@/lib/whatsapp-branch-dialogue-store":{cancelBranchDialogue:async()=>{}},
    "@/lib/qararah-exchange":{tripoliDate:()=>"2026-01-18"},
    "@/lib/supabase/admin":{createAdminClient:()=>db},
    "@/lib/whatsapp-center-sales":{centerSales:run},"@/lib/whatsapp-center-reps":{centerReps:run}});
  const send=(text,phone="a",save=true)=>api.handleCenter(phone,text,user,commands,save,()=>{});
  return {send,user,sessions,calls};
}
test("menu, region, custom dates, file formats and revocation",async()=>{
  const {send,user,calls}=setup();
  assert.equal(await send("1"),null);
  assert.match((await send("السلام عليكم")).text,/المبيعات/);
  assert.match((await send("١")).text,/طرابلس/);
  assert.match((await send("11")).text,/مخصصة/);
  await send("7");
  await send("2025-02-30 2026-01-15");
  assert.equal(calls.length,0);
  assert.match((await send("2025-12-01 2026-01-15")).text,/ملخص/);
  assert.deepEqual(calls[0],[["sabaa","wadi_al_rabee","ain_zara"],"2025-12-01","2026-01-15"]);
  assert.deepEqual((await send("PDF")).document.formats,["pdf"]);
  assert.equal((await send("Excel")).document.retryPermissions.length,3);
  user.allowed_commands=user.allowed_commands.filter(p=>p!=="sales_center sabaa");
  assert.match((await send("PDF")).text,/صلاحية/);
  assert.equal(calls.length,3);
});
test("single branch, monthly rep ranking, details, return and exit",async()=>{
  const {send,user,calls}=setup();
  user.branch_id="sabaa";
  await send("أداء المندوبين");
  await send("2");
  await send("6");
  assert.deepEqual(calls[0],[["sabaa"],"2025-12-01","2025-12-31","fresh",undefined]);
  await send("مندوب ٢");
  assert.equal(calls[1].at(-1),2);
  await send("رجوع");
  assert.equal(calls[2].at(-1),undefined);
  assert.match((await send("رجوع")).text,/التحصيل/);
  await send("خروج");
  assert.equal(await send("1"),null);
});
test("scope isolation, preview, expiry and dialect shortcuts",async()=>{
  const {send,user,sessions,calls}=setup();
  user.allowed_commands=["sales_center sabaa"];
  assert.doesNotMatch((await send("القائمة","a",false)).text,/المندوبين/);
  assert.equal(sessions.size,0);
  await send("شن بعنا الشهر اللي فات؟");
  assert.deepEqual(calls[0],[["sabaa"],"2025-12-01","2025-12-31"]);
  assert.equal((await send("pdf","b")).document,undefined);
  sessions.get("a").expires_at="2000";
  assert.equal((await send("pdf")).document,undefined);
  assert.equal(calls.length,1);
  assert.equal(input.legacyRequests.get(input.centerInput("شن بعنا اليوم؟")),"4");
  assert.equal(input.isCenterInput("أداء المندوبين"),true);
  assert.equal(input.isCenterInput("رسالة عادية"),false);
});
