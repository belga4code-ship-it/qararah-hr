import {getInteractiveResponse, replyButtonsToInteractive} from "@whiskeysockets/baileys";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as policy from "../src/lib/whatsapp-report-policy.ts";

// Isolate all providers, environment and storage. Never use a live credential or media file.
function compile(path, extra = "") {
  const source = readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source + extra, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const run = new Function("exports", "require", "process", "fetch", outputText);
  return (env = {}, fetch, mocks = {}) => {
    const exports = {};
    run(exports, name => mocks[name] || {}, { env }, fetch);
    return exports;
  };
}
const helper = compile("lib/whatsapp-owner-voice.ts");
const qr = compile("lib/whatsapp-qr-runtime.ts", "\nexport { handleMessage };");
const webhook = compile("app/api/whatsapp-reports/webhook/route.ts");
const enabled = { WHATSAPP_OWNER_VOICE_ENABLED: "true", OPENAI_API_KEY: "mock",
  WHATSAPP_CLOUD_TOKEN: "mock", WHATSAPP_PHONE_NUMBER_ID: "1" };
const mediaUrl = "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1";
const mime = "audio/ogg; codecs=opus";
function page(...packets) {
  const header = Buffer.alloc(27);
  header.write("OggS");
  header[26] = packets.length;
  return Buffer.concat([header, Buffer.from(packets.map(p => p.length)), ...packets]);
}
const head = page(Buffer.from("OpusHead"), Buffer.from("OpusTags"));
const frame = page(Buffer.from([8]));
const note = Buffer.concat([head, frame]);
const audio = { voice: true, id: "1", mime_type: mime };
const qrAudio = { ptt: true, seconds: 1, mimetype: mime, fileLength: note.length };

test("only exact commands and approved Arabic aliases yield a canonical command", () => {
  const { ownerVoiceCommand: parse } = helper();
  for (const command of "اليوم أمس الشهر المبيعات التحصيل الديون الأرباح الفروع المندوبين صورة القائمة".split(" "))
    assert.equal(parse(command), command);
  for (const [phrase, expected] of [
    ["شن بعنا اليوم", "اليوم"], ["قداش بعنا اليوم؟", "اليوم"], ["وريني مبيعات اليوم", "اليوم"],
    ["مبيعات اليوم", "اليوم"], ["قداش حصلنا اليوم", "تحصيل اليوم"], ["تحصيل اليوم", "تحصيل اليوم"],
    ["مبيعات الأسبوع", "الأسبوع"], ["أداء الشركة","الشهر"], ["مقارنة الفروع","الفروع"],
    ["مبيعات أمس", "أمس"], ["مبيعات امس", "أمس"], ["السَّلام عليكم.", "القائمة"],
  ]) assert.equal(parse(phrase), expected);
  for (const phrase of ["", "1", "PDF", "اليوم أمس", "شن بعنا اليوم وغدوة", "وريني", "السلام عليكم صورة",
    "قداش حصلنا", "مبيعات أمس\nالقائمة", "احذف الديون", "اليوم، التحصيل", "صورة ١"])
    assert.equal(parse(phrase), undefined);
});

test("both opt-ins are required before loading media", async () => {
  let calls = 0;
  for (const env of [{}, { ...enabled, OPENAI_API_KEY: " " }, { ...enabled, WHATSAPP_OWNER_VOICE_ENABLED: "TRUE" }]) {
    const result = await helper(env).readOwnerVoice(() => { calls++; });
    assert.match(result.reply, /غير مفعّلة/);
  }
  assert.equal(calls, 0);
});

test("bound declarations, streamed bytes and actual Opus duration before transcription", async () => {
  let calls = 0;
  const { qrVoice, readOwnerVoice } = helper(enabled, () => { calls++; });
  for (const fields of [{ seconds: 31 }, { fileLength: 1048577 }, { ptt: false }, { mimetype: "audio/mp4" }])
    await assert.rejects(qrVoice({ ...qrAudio, ...fields }, () => { calls++; }));
  await assert.rejects(qrVoice(qrAudio, async () => [note, frame]));
  const long = Buffer.concat([head, ...Array(1501).fill(frame)]);
  const timestamp = Buffer.from(note);
  timestamp.writeBigInt64LE(48000n * 40n, head.length + 6);
  for (const data of [long, timestamp, head, note.subarray(0, -1), Buffer.alloc(1048577)])
    assert.match((await readOwnerVoice(async () => data)).reply, /تعذر/);
  assert.equal(calls, 0);
});

test("Cloud rejects untrusted media origins, paths, metadata and oversized streams", async () => {
  for (const url of [mediaUrl.replace("https:", "http:"), mediaUrl.replace(".com", ".com.invalid"),
    mediaUrl.replace(".com", ".com:8443"), mediaUrl.replace("//", "//user@"), mediaUrl.replace("whatsapp_business", "other")]) {
    let calls = 0;
    const { cloudVoice } = helper(enabled, () => {
      calls++;
      return Response.json({ url, mime_type: mime, file_size: note.length });
    });
    await assert.rejects(cloudVoice(audio));
    assert.equal(calls, 1);
  }
  let calls = 0;
  const { cloudVoice } = helper(enabled, () => {
    calls++;
    return calls === 1 ? Response.json({ url: mediaUrl, mime_type: mime, file_size: note.length }) :
      new Response(Buffer.concat([note, frame]));
  });
  for (const voice of [false, undefined, "true"]) await assert.rejects(cloudVoice({ ...audio, voice }));
  await assert.rejects(cloudVoice({ ...audio, id: "../other" }));
  await assert.rejects(cloudVoice(audio));
  assert.equal(calls, 2);
});

const controls=compile("lib/whatsapp-owner.ts")();
async function simulate(provider, { pilotCard, button, user = {}, env = enabled, transcript = "شن بعنا اليوم؟",
  revoke = false, failure, text = false, duplicate = false } = {}) {
  const events = [], logs = [], requests = [], commands = [];
  const owner = { enabled: true, branch_id: "holding", owner_mode: true, ...user };
  const db = { from(table) {
    const data = table === "whatsapp_report_settings" ? { enabled: true, provider } :
      table === "whatsapp_report_users" ? owner : table === "whatsapp_report_commands" ? [] :
      duplicate ? null : { id: "mock", status: "received" };
    return {
      select() { return this; }, eq() { return this; },
      upsert(row) { logs.push(row); return this; }, update(row) { logs.push(row); return this; },
      single: () => ({ data }), maybeSingle: () => ({ data }),
    };
  } };
  const png = Buffer.from("mock PNG");
  const fetch = async (url, options) => {
    requests.push([String(url), options]);
    if (String(url) === mediaUrl) return new Response(note);
    if (String(url).endsWith("/v23.0/1")) return Response.json({ url: mediaUrl, mime_type: mime, file_size: note.length });
    if (String(url).endsWith("/transcriptions")) {
      events.push("transcribe");
      if (revoke === true) owner.owner_mode = false;
      if (failure === "speech") throw Error("mock failure");
      return Response.json({ text: transcript });
    }
    if (url.endsWith("/media")) {
      events.push("upload");
      if (failure === "send") return new Response(null, { status: 400 });
      return Response.json({ id: "mock-image" });
    }
    if (url.endsWith("/messages")) {
      if (failure === "message") return new Response(null,{status:400});
      const data=JSON.parse(options.body);
      events.push(data.interactive?.action.buttons.map(b=>b.reply.id) || data.image.id);
    }
    return Response.json({});
  };
  const mocks = {
    "@/lib/whatsapp-owner":controls,
    "@/lib/whatsapp-owner-voice": helper(env, fetch, { "@/lib/whatsapp-report-policy": policy }),
    "@/lib/whatsapp-owner-image": { ownerImage: async () => {
      events.push("render");
      if (failure === "render") throw Error("render");
      return png;
    } },
    "@/lib/supabase/admin": { createAdminClient: () => db },
    "@/lib/whatsapp-center-input": { isCenterInput: () => true },
    "@/lib/whatsapp-catalog-policy": { isCatalogRequest: () => false },
    "@/lib/whatsapp-busy": { beginWhatsAppOperation: () => ({ stopWaiting() {}, release() {} }) },
    "@/lib/whatsapp-report-policy": { isRetryPdfCommand: () => false, splitWhatsAppText: text => [text] },
    "@/lib/whatsapp-reports": {
      validMetaSignature: () => true, normalizePhone: String, normalizeCommand: String,
      sendWhatsAppText: async (_, body) => events.push(body),
      sendWhatsAppReport: async (_, body) => events.push(body),
      evaluateReportRequest: async (_, command) => {
        commands.push(command);
        if(controls.isHealthButton(command))return {status:"success",text:"health",reportKey:"branch_health",quickMenu:controls.healthButtons(true,false)};
        if (revoke === "report") owner.owner_mode = false;
        return { status: "success", text: "summary", imageReport: pilotCard ? {key:"pilot_profit"} : {}, ...(button?{quickMenu:controls.ownerButtons(new Set(["sales_center"]),"menu")}:{}) };
      },
    },
    "@whiskeysockets/baileys": { getInteractiveResponse, downloadContentFromMessage: async () => {
      events.push("download");
      return [note];
    } },
  };
  if (provider === "qr") {
    const socket = { sendMessage: async (_, msg) => {
      if (msg.image && failure === "send") throw Error("send");
      events.push(msg.replyButtons?.buttons.map(b=>b.id) || msg.text || msg.image);
    } };
    await qr(env, fetch, mocks).handleMessage(socket, {
      key: { id: "mock", remoteJid: "mock@s.whatsapp.net" },
      message: button ? {templateButtonReplyMessage:{selectedId:button,selectedDisplayText:"fake"}} : text ? { conversation: "صورة" } : { audioMessage: qrAudio },
    });
  } else {
    const message = { id: "mock", from: "mock", ...(button?{type:"interactive",interactive:{type:"button_reply",button_reply:{id:button,title:"fake"}}}:text ? { type: "text", text: { body: "صورة" } } : { type: "audio", audio }) };
    await webhook(env, fetch, mocks).POST(new Request("https://example.invalid", { method: "POST",
      body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [message] } }] }] }) }));
  }
  return { events, logs, requests, commands };
}

for (const provider of ["cloud", "qr"]) {
  test(provider + " simplified display supports buttons and images without granting voice", async () => {
    const user = { owner_mode: false, simplified_reports: true };
    const button = "qararah.owner.v1.sales";
    const result = await simulate(provider, { user, button });
    assert.deepEqual(result.commands, ["المبيعات"]);
    assert.ok(result.events.includes("render"));
    assert.equal(result.events.at(-1)[0], button);
    assert.deepEqual((await simulate(provider, { user })).requests, []);
    for (const change of [{ enabled: false }, { branch_id: "gr" }, { simplified_reports: "true" }]) {
      assert.deepEqual((await simulate(provider, { button, user: { ...user, ...change } })).commands, []);
    }
  });
  test(provider + " requires strict owner permission, deduplicates and rechecks after transcription", async () => {
    for (const options of [{ user: { enabled: false } }, { user: { branch_id: "other" } },
      { user: { owner_mode: "true" } }, { user: { owner_mode: false }, env: {} }, { duplicate: true }]) {
      const { requests, commands, events } = await simulate(provider, options);
      assert.deepEqual([...requests, ...commands, ...events], []);
    }
    const revoked = await simulate(provider, { revoke: true });
    assert.equal(revoked.events.at(-1), "transcribe");
    assert.deepEqual(revoked.commands, []);
    const duringReport = await simulate(provider, { revoke: "report" });
    assert.deepEqual(duringReport.commands, ["اليوم"]);
    assert.equal(duringReport.events.at(-1), "transcribe");
  });
  test(provider + " disabled, ambiguous and failed transcription yield safe text only", async () => {
    for (const [options, pattern] of [[{ env: {} }, /غير مفعّلة/],
      [{ transcript: "شن بعنا اليوم وغدوة" }, /واحدًا/], [{ failure: "speech" }, /تعذر/]]) {
      const { events, commands, requests, logs } = await simulate(provider, options);
      assert.deepEqual(commands, []);
      assert.match(events.at(-1), pattern);
      if (options.env) assert.equal(requests.length + events.length, 1);
      assert.doesNotMatch(JSON.stringify(logs), /شن بعنا|mock failure/);
    }
  });
  test(provider + " sends Arabic audio for transcription, evaluates only canonical text and sends PNG last", async () => {
    const { events, commands, requests, logs } = await simulate(provider);
    assert.deepEqual(commands, ["اليوم"]);
    assert.equal(logs[0].command_text, "[voice]");
    assert.doesNotMatch(JSON.stringify(logs), /شن بعنا|اليوم/);
    assert(requests.every(([, options]) => options.redirect === "error" && options.cache === "no-store"));
    const form = requests.find(([url]) => url === "https://api.openai.com/v1/audio/transcriptions")[1].body;
    assert.equal(form.get("language"), "ar");
    assert.equal(form.get("file").size, note.length);
    if (provider === "cloud") {
      assert.equal(requests.at(-2)[1].body.get("file").type, "image/png");
      assert.deepEqual(events, ["transcribe", "summary", "render", "upload", "mock-image"]);
    } else assert.deepEqual(events, ["download", "transcribe", "summary", "render", Buffer.from("mock PNG")]);
  });
  test(provider + " pilot sends only the chart with text fallback on failure",async()=>{
    for (const failure of [undefined,"render","send",...(provider==="cloud"?["message"]:[])]) {
      const {events} = await simulate(provider,{pilotCard:true,text:true,failure});
      assert.equal(events[0],"render");
      assert.equal(events.filter(e=>e==="summary").length,failure?1:0,JSON.stringify({failure,events}));
    }
  });
  test(provider + " preserves successful text on image generation and transport failures", async () => {
    for (const failure of ["render", "send"]) {
      const { events, logs } = await simulate(provider, { failure, text: true });
      assert.deepEqual(events.slice(0, 2), ["summary", "render"]);
      assert.equal(logs.at(-1).send_status, "sent");
    }
  });
}

for(const provider of ["qr","cloud"]){
  test(provider+" uses only verified owner button IDs and keeps text and PNG",async()=>{
    const button="qararah.owner.v1.receipts";
    const {commands,events}=await simulate(provider,{button});
    assert.deepEqual(commands,["التحصيل"]);
    assert.deepEqual(events.at(-1),["qararah.owner.v1.sales",button,"qararah.owner.v1.more"]);
    assert.equal(events[0],"summary");
    for(const bad of [{button:"unknown"},{button,user:{owner_mode:false}},{button,duplicate:true}]){
      assert.deepEqual((await simulate(provider,bad)).commands,[]);
    }
    assert.deepEqual((await simulate(provider,{button,revoke:"report"})).events,[]);
  });
}
test("Baileys supports the quick reply payload and native response IDs",()=>{
  const menu=controls.ownerButtons(new Set(["sales_center"]),"menu");
  assert.doesNotThrow(()=>replyButtonsToInteractive(menu));
  const response=getInteractiveResponse({interactiveResponseMessage:{nativeFlowResponseMessage:{name:"quick_reply",paramsJson:JSON.stringify({id:menu.buttons[0].id})}}});
  assert.equal(controls.ownerButtonCommand(response.id),"المبيعات");
});

for (const provider of ["qr","cloud"]) {
  test(provider+" health buttons work independently of owner mode, disabled numbers are rejected",async()=>{
    const user={branch_id:"gr",owner_mode:false};
    const button="qararah.health.quick";
    const reply=await simulate(provider,{user,button});
    assert.deepEqual(reply.commands,["فحص الفروع"]);
    assert.deepEqual(reply.events,["health",["qararah.health.quick","qararah.health.full","qararah.health.details"]]);
    assert.deepEqual((await simulate(provider,{user:{...user,enabled:false},button})).commands,[]);
  });
}
