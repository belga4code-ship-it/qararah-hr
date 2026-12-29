import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as delivery from "../src/lib/whatsapp-file-delivery.ts";
import * as top from "../src/lib/whatsapp-top-debts.ts";
import * as image from "../src/lib/whatsapp-top-debt-image.ts";
import sharp from "sharp";

const command = { branch_id: "sabaa", enabled: true, report_key: "customer_group_collections", phrase: "تحصيل مجموعات العملاء السبعة" };
const user = { name: "مدير", branch_id: "holding", enabled: true, allowed_commands: [command.phrase] };
const rows = Array.from({ length: 23 }, (_, i) => ({ group: "عميل <مثال> & " + i, currency: "LYD",
  openingDebt: 100, totalInvoiced: 2100, closingDebt: i * 1000, totalCashReceived: i % 2 ? 0 : 50 }));
const input = { rows, year: 2026, branch: "السبعة", branchId: "sabaa", asOf: "2026-05-01",
  fetchedAt: "2026-05-01", receiptsAvailable: true, warnings: [] };

test("rank twenty accounts and include smaller debts in branch denominator", async () => {
  const { text, document } = top.topDebtReport(input);
  assert.equal(document.rows.length, 20);
  assert.deepEqual(document.rows.map(r => r.at(-1)), rows.slice(3).reverse().map(r => r.closingDebt));
  assert.match(text, /253,000/);
  assert.match(text, /250,000/);
  assert.match(text, /98.8%/);
  assert.match(text, /السنة · 10/);
  assert.deepEqual(document.formats, ["pdf"]);
  const metadata = await sharp(await image.debtImage(document)).metadata();
  assert.deepEqual([metadata.width, metadata.height], [1600, 2263]);
});

test("boundary, missing receipts, no debt, and separate currencies", () => {
  const {text,document} = top.topDebtReport({...input, receiptsAvailable:false,
    rows:[{...rows[0],closingDebt:999.999},rows[1],{...rows[2],currency:"USD"}]});
  assert.equal(document.rows.length,2);
  assert.equal(document.rows[1][4],null);
  assert.match(text,/غير متاحة/);
  assert.match(text,/50.0%/);
  assert.match(text,/USD/);
  assert.equal(top.topDebtReport({...input,rows:[rows[0]]}).document,undefined);
});

function compile(file, mocks) {
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/"+file,import.meta.url),"utf8"),
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports = {};
  new Function("exports","require",code)(exports,name=>mocks[name]||{});
  return exports;
}
test("QR and Cloud deliver summary, image and PDF only after branch authorization", async t => {
  const calls = [], qr = [], cloud = [];
  const db = {from: table=>({select:()=>({eq:()=>table==="whatsapp_report_users" ?
    {maybeSingle:async()=>({data:user})} : {data:[command]}})})};
  const mocks = {
    "node:crypto":crypto, "@/lib/whatsapp-report-policy":policy,"@/lib/whatsapp-top-debts":top,
    "@/lib/whatsapp-file-delivery":delivery, "@/lib/whatsapp-top-debt-image":image,
    "@/lib/whatsapp-center-input":{centerInput:s=>s,legacyRequests:new Map()},
    "@/lib/whatsapp-catalog-policy":{isCatalogRequest:()=>false},
    "@/lib/supabase/admin":{createAdminClient:()=>db},"@/lib/qararah-exchange":{tripoliDate:()=>input.asOf},
    "@/lib/erpnext-group-collections":{fetchCustomerGroupCollections:async(...args)=>{calls.push(args);return input;}},
    "@/lib/whatsapp-report-files":{createPdfReportFile:async()=>({fileName:"top.pdf",bytes:Buffer.from("pdf"),mimeType:"application/pdf"})}
  };
  const reports=compile("whatsapp-reports.ts",mocks);
  mocks["@/lib/whatsapp-reports"]=reports;
  const sender="+218900000000";
  const old={...process.env};
  t.after(()=>{process.env=old; delete globalThis.__qararahQrRuntime;});
  process.env.WHATSAPP_ERP_READ_ONLY_CONFIRMED="true";
  assert.equal((await reports.evaluateReportRequest(sender,"أعلى 20 مديونية انباك")).status,"denied");
  assert.match((await reports.evaluateReportRequest(sender,"أعلى 20 مديونية")).text,/السبعة/);
  assert.equal(calls.length,0);
  assert.ok(policy.isReportAlias("أعلى ٢٠ مديونية السبعة"));
  const result=await reports.evaluateReportRequest(sender,"أعلى ٢٠ مديونية السبعة");
  assert.deepEqual(calls,[["sabaa",2026,null,{byCustomer:true,asOf:input.asOf}]]);
  assert.equal(result.retryCommand,command.phrase);
  globalThis.__qararahQrRuntime={status:"connected",socket:{sendMessage:async(_,body)=>qr.push(Object.keys(body)[0])}};
  await compile("whatsapp-qr-runtime.ts",mocks).sendQrReport(sender,result.text,result.document);
  process.env.WHATSAPP_CLOUD_TOKEN="test";
  process.env.WHATSAPP_PHONE_NUMBER_ID="test";
  t.mock.method(globalThis,"fetch",async(url,{body})=>{
    if (url.endsWith("/messages")) cloud.push(JSON.parse(body).type);
    return {ok:true,json:async()=>({id:"fake"})};
  });
  await reports.sendWhatsAppReport(sender,result.text,result.document);
  assert.deepEqual(qr,["text","image","document"]);
  assert.deepEqual(cloud,qr);
});
