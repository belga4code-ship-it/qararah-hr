import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as crypto from "node:crypto";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as delivery from "../src/lib/whatsapp-file-delivery.ts";
import * as history from "../src/lib/customer-debt-history.ts";
import * as reconciliation from "../src/lib/customer-group-reconciliation.ts";
const top = compile("whatsapp-top-debts.ts", {"./customer-debt-history":history,"./customer-group-reconciliation":reconciliation});
import * as image from "../src/lib/whatsapp-top-debt-image.ts";
import sharp from "sharp";

const command = { branch_id: "sabaa", enabled: true, report_key: "customer_group_collections", phrase: "تحصيل مجموعات العملاء السبعة" };
const user = { id:"demo", name: "مدير", branch_id: "holding", enabled: true, allowed_commands: [command.phrase] };
const rows = Array.from({ length: 23 }, (_, i) => ({ group: "عميل <مثال> & " + i, currency: "LYD",
  openingDebt: 100, openingCredit:0, closingCredit:0, months:[{month:"2026-01", openingNet:100,
    closingNet:i*1000, invoiced:2100, cashReceived:i%2?0:50, ledgerPaid:50, returned:0, otherChanges:i*1000-2150}], totalInvoiced: 2100, closingDebt: i * 1000, totalCashReceived: i % 2 ? 0 : 50 }));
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
test("QR and Cloud send image first, then PDF on demand without a second ERP read", async t => {
  const calls = [], qr = [], cloud = [];
  const saved=[];
  const db = {from: table=>({upsert:async row=>{saved.push(row);return {};},select:()=>({eq:()=>table==="whatsapp_report_users" ?
    {maybeSingle:async()=>({data:user})} : {data:[command]}})})};
  const mocks = {
    "@/lib/whatsapp-centers":{clearCenter:async()=>{}},
    "@/lib/whatsapp-branch-dialogue-store":{cancelBranchDialogue:async()=>{}},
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
  const result=await reports.evaluateReportRequest(sender,"أعلى ٢٠ مديونية السبعة",{saveInteraction:true});
  assert.equal(saved[0].state.debt.replies.length,20);
  assert.match(result.text,/15 دقيقة/);
  assert.deepEqual(calls,[["sabaa",2026,null,{byCustomer:true,historyLimit:100,asOf:input.asOf}]]);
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
  assert.deepEqual(qr,["text","image"]);
  assert.deepEqual(cloud,qr);
  assert.match(result.text,/100 مديونية اكتب PDF/);
  mocks["@/lib/whatsapp-centers"].handleCenter = async () => ({
    legacy:"أعلى 20 مديونية السبعة", debtPdf:{branch:"sabaa",asOf:saved[0].state.debt.asOf,document:saved[0].state.debt.expanded}
  });
  const expanded = await reports.evaluateReportRequest(sender,"PDF",{saveInteraction:true});
  assert.equal(expanded.document.rows.length,22);
  assert.equal(calls.length,1); // No second annual ERP read
  assert.equal(saved.length,1);
  qr.length=cloud.length=0;
  await compile("whatsapp-qr-runtime.ts",mocks).sendQrReport(sender,expanded.text,expanded.document);
  await reports.sendWhatsAppReport(sender,expanded.text,expanded.document);
  assert.deepEqual(qr,["text","document"]);
  assert.deepEqual(cloud,qr);
  const legacy = "أعلى 20 مديونية السبعة";
  mocks["@/lib/whatsapp-centers"].handleCenter = async () => ({legacy, actual:{minimum:5000,branch:"sabaa"}});
  const actual = compile("whatsapp-actual-debt.ts", {"./command-details":details,"./whatsapp-top-debts":top});
  mocks["./whatsapp-actual-debt"] = {fetchActualDebt:async (branch,date,minimum) => {
    assert.deepEqual([branch,date,minimum],["sabaa",input.asOf,5000]);
    return actual.actualDebt({currency:"LYD",warnings:[],rows:rows.map(r=>({
      value:r.closingDebt,cells:["عميل 0911234567","مجموعة",0,0,0,r.closingDebt,"ترتفع",null,null,null,null,null]
    }))},branch,"السبعة",date,minimum);
  }};
  const preview = await reports.evaluateReportRequest(sender,"3",{saveInteraction:true});
  assert.equal(preview.document.key,"actual_debt_preview");
  assert.equal(preview.document.rows.length,18);
  assert.doesNotMatch(JSON.stringify(saved[1]),/0911234567/);
  mocks["@/lib/whatsapp-centers"].handleCenter = async () => ({
    legacy,debtPdf:{branch:"sabaa",asOf:input.asOf,document:saved[1].state.debt.expanded}
  });
  const actualPdf = await reports.evaluateReportRequest(sender,"PDF",{saveInteraction:true});
  assert.equal(actualPdf.document.key,"actual_debt");
  assert.deepEqual(actualPdf.document.rows,preview.document.rows);
  assert.equal(calls.length,1);
});

test("history picks latest receipt by customer and currency, searches older receipts and rejects future invoices", async () => {
  const calls = [];
  const accounts = rows.slice(1,3).map((row,i) => ({ ...row,customerCode:"C"+i }));
  const receipt = {party:"C1", paid_from_account_currency:"LYD", paid_amount:100};
  const results = await history.debtHistory(accounts,[
    {...receipt,posting_date:"2026-03-15"},{...receipt,posting_date:"2026-01-05"},
    {...receipt,posting_date:"2026-04-15",paid_from_account_currency:"USD"},
  ],"Demo","2026-05-01",new URL("https://example.invalid"),async url=>{
    const filters=Object.fromEntries(JSON.parse(url.searchParams.get("filters")).map(([k,,v])=>[k,v]));
    calls.push(filters);
    assert.equal(filters.company,"Demo");
    assert.equal(filters.docstatus,1);
    assert.equal(filters.posting_date,"2026-05-01");
    if (filters.party) return {data:[{posting_date:"2025-05-01"}]};
    return {data:[{posting_date:filters.customer==="C0"?"2027-01-02":"2026-03-14"}]};
  });
  assert.equal(calls.length,3);
  assert.deepEqual(results,[{lastPayment:"2026-03-15",lastPurchase:"2026-03-14"},
    {lastPayment:"2025-05-01",lastPurchase:null}]);
});

test("hide phone numbers, preserve code and reconcile the gross closing difference",()=>{
  const r = {...rows[1],group:"معرض C123 / ٠٩١٢٣٤٥٦٧٨",openingDebt:559,totalInvoiced:437957,totalCashReceived:196330,
    closingDebt:367110,months:[{month:"2026-01",openingNet:559,closingNet:367110,closingDebt:367110,
    invoiced:437957,cashReceived:196330,ledgerPaid:196330,returned:0,otherChanges:124924}]};
  const result=top.topDebtReport({...input,rows:[r],history:[{lastPayment:"2026-04-01",lastPurchase:"2026-01-02"}]});
  assert.equal(result.document.debts[0].days,30);
  assert.equal(result.document.debts[0].difference,124924);
  assert.doesNotMatch(JSON.stringify(result),/٠٩١/);
  assert.match(result.replies[0],/C123/);
  assert.match(result.replies[0],/124,924/);
  assert.match(result.replies[0],/2026-01-02/);
});

test("payment bands include boundary days and keep missing history neutral", () => {
  assert.deepEqual([0,30,31,60,61,90,91,365,null].map(day => image.paymentBand(day).fill),
    ["#d3f5df","#d3f5df","#ffe577","#ffe577","#dc252c","#dc252c","#790c22","#790c22","#edf1f5"]);
});

test("expanded PDF caps at 100 with continuous ranks, latest receipts and five pages", async () => {
  const accounts = Array.from({length:105},(_,i)=>({...rows[1],customerCode:"C"+i,closingDebt:i*1000}));
  const receipts = accounts.map(r=>({party:r.customerCode,paid_from_account_currency:"LYD",paid_amount:1,posting_date:"2026-04-01"}));
  const dates = await history.debtHistory(accounts,receipts,"Demo",input.asOf,new URL("https://example.invalid"),
    async ()=>{throw Error("unexpected history lookup");},100);
  const { document } = top.topDebtReport({...input,rows:accounts,history:dates},100);
  assert.equal(document.rows.length,100);
  assert.equal(document.rows[99][5],5000);
  assert.equal(document.debts[99].days,30);
  assert.deepEqual(document.summary,["LYD   ·   5,450,000"]);
  const pdf = await image.expandedDebtPdf(document);
  assert.equal(pdf.subarray(0,4).toString(),"%PDF");
  assert.match(pdf.toString("latin1"),/\/MediaBox \[0 0 841\.89 595\.28\]/);
  assert.equal(pdf.toString("latin1").match(/\/Type \/Page\b/g).length,5);
  assert.ok(pdf.length < 500000);
});

test("older payments are batched without dropping first twenty purchase dates", async () => {
  const accounts = rows.slice(1).map((r,i)=>({...r,customerCode:"C"+i}));
  const receipts = accounts.slice(2).map(r=>({party:r.customerCode,paid_from_account_currency:"LYD",paid_amount:1,posting_date:"2026-04-01"}));
  let batches = 0;
  const dates = await history.debtHistory(accounts,receipts,"Demo",input.asOf,new URL("https://example.invalid"),async url=>{
    if (url.searchParams.get("group_by")==="party") {
      batches++;
      return {data:[{party:"C1",latest:"2025-10-10"}]};
    }
    return {data:[{posting_date:"2026-04-02"}]};
  },100);
  assert.equal(batches,1);
  assert.equal(dates[19].lastPurchase,"2026-04-02");
  assert.equal(dates[20].lastPayment,"2025-10-10");
  assert.equal(dates[21].lastPayment,null);
});

test("invoice counts follow rank, approved period, customer and currency; receipts sum across months",async()=>{
  const accounts = [1,3,2].map(i=>({...rows[i],customerCode:i===2?"B":"A",currency:i===1?"USD":"LYD",
    months:[{...rows[i].months[0],receiptCount:i},{...rows[i].months[0],receiptCount:2}]}));
  const filters=[];
  const counts=await history.debtInvoiceCounts(accounts,"Demo","2026-01-01",input.asOf,new URL("https://example.invalid"),async url=>{
    const f=JSON.parse(url.searchParams.get("filters"));
    filters.push(f);
    return {data:[{customer:"A",invoice_count:f.find(([k])=>k==="party_account_currency")[2]==="USD"?2:8}]};
  });
  assert.deepEqual(filters[0].slice(0,5),[["company","=","Demo"],["docstatus","=",1],["is_return","=",0],
    ["posting_date",">=","2026-01-01"],["posting_date","<=",input.asOf]]);
  assert.deepEqual(counts,[8,0,2]);
  const {document}=top.topDebtReport({...input,rows:accounts,invoiceCounts:counts},100);
  assert.deepEqual(document.debts.map(d=>[d.invoiceCount,d.receiptCount]),[[8,5],[0,4],[2,3]]);
  assert.equal(top.topDebtReport({...input,receiptsAvailable:false},100).document.debts[0].receiptCount,null);
});

test("restricted invoice aggregation falls back to invoice names; failed pages stay unknown", async()=>{
  const args=[[{...rows[2],customerCode:"A"}],"Demo","2026-01-01",input.asOf,new URL("https://example.invalid")];
  const page = Array.from({length:500},(_,i)=>({customer:"A",name:"INV"+i}));
  const query=async url=>{
    if(url.searchParams.has("group_by")) throw Error("restricted");
    return {data:url.searchParams.get("limit_start")==="0"?page:[{customer:"A",name:"INV500"}]};
  };
  assert.deepEqual(await history.debtInvoiceCounts(...args,query),[501]);
  assert.deepEqual(await history.debtInvoiceCounts(...args,async url=>{
    if(url.searchParams.get("limit_start")==="500") throw Error("failed");
    return query(url);
  }),[null]);
});

import * as details from "../src/lib/command-details.ts";
import { customerPdf } from "../src/lib/whatsapp-customer-pdf.mjs";
test("actual debts use an inclusive threshold and landscape preview of the first 20 of 100", async () => {
  const {actualDebt} = compile("whatsapp-actual-debt.ts", {"./command-details":details,"./whatsapp-top-debts":top});
  const data = {currency:"LYD",warnings:[],rows:Array.from({length:120},(_,i)=>({
    value:i*1000, cells:["شركة الرخام والتوريدات "+i,"مجموعة المبيعات",123456,45600,12000,i*1000,"ترتفع","2026-02-15",12000,75,"2026-04-30",45600]
  }))};
  const run = m => actualDebt(data,"sabaa","السبعة",input.asOf,m);
  const {document,expanded,replies}=run(1000);
  assert.equal(replies.length,20);
  assert.equal(expanded.rows.length,100);
  assert.deepEqual(document.rows,expanded.rows.slice(0,20));
  assert.equal(expanded.columns.length,13);
  assert.equal(expanded.rows[0][6],"119,000");
  assert.equal(run(118000).expanded.rows.length,2);
  assert.equal(run(120000).document,undefined);
  const png = await image.debtImage(document);
  const {width,height}=await sharp(png).metadata();
  assert.ok(width>height);
  const pdf = await customerPdf(expanded,details.debtWidths);
  assert.ok(pdf.length>1000 && pdf.length<=100_000_000);
  assert.match(pdf.toString("latin1"),/MediaBox \[0 0 841\.89 595\.28\]/);
});
