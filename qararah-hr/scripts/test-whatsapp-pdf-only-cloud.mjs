import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createRequire } from "node:module";
import * as policy from "../src/lib/whatsapp-report-policy.ts";
import * as errors from "../src/lib/whatsapp-report-errors.ts";
const nativeRequire = createRequire(import.meta.url);

test("Cloud sends the detail PDF without generating Excel", async () => {
  let excels = 0, pdfs = 0; const requests = [];
  const mocks = { "server-only": {}, "node:crypto": nativeRequire("node:crypto"),
    "@/lib/whatsapp-report-policy": policy, "@/lib/whatsapp-report-errors": errors,
    "@/lib/whatsapp-report-export": { formatWhatsAppNumber: String },
    "@/lib/whatsapp-report-files": { createExcelReportFile: async () => { excels++; throw Error("unexpected"); },
      createPdfReportFile: async () => { pdfs++; return { bytes: new Uint8Array([1]), fileName: "report.pdf", mimeType: "application/pdf" }; } } };
  const code = ts.transpileModule(readFileSync(new URL("../src/lib/whatsapp-reports.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", code)(module, module.exports, name => mocks[name] || {});
  const oldFetch = globalThis.fetch, token = process.env.WHATSAPP_CLOUD_TOKEN, id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  globalThis.fetch = async (url, opts) => { requests.push({ url: String(url), body: opts.body }); return { ok: true, status: 200, json: async () => ({ id: "media" }) }; };
  process.env.WHATSAPP_CLOUD_TOKEN = "test"; process.env.WHATSAPP_PHONE_NUMBER_ID = "123";
  try {
    await module.exports.sendWhatsAppReport("+218900000000", "ملخص", { formats: ["pdf"] });
    assert.equal(excels, 0); assert.equal(pdfs, 1); assert.equal(requests.length, 3);
    assert.equal(JSON.parse(requests[0].body).type, "text"); assert.match(requests[1].url, /media$/);
    assert.equal(JSON.parse(requests[2].body).type, "document");
  } finally { globalThis.fetch = oldFetch; if (token === undefined) delete process.env.WHATSAPP_CLOUD_TOKEN; else process.env.WHATSAPP_CLOUD_TOKEN = token;
    if (id === undefined) delete process.env.WHATSAPP_PHONE_NUMBER_ID; else process.env.WHATSAPP_PHONE_NUMBER_ID = id; }
});
