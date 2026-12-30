import assert from "node:assert/strict";
import test from "node:test";
import { debtReader } from "../src/lib/manager-debt-read.ts";

test("Scoped ERP reader refuses writes, cross-origin, wrong reports and unexpected parameters", async () => {
  const base="https://erp.garrara.ly";
  const read=debtReader({url:base,company:"test",key:"mock",secret:"mock"},"2026-12-31");
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async (_,init)=>{ calls++;assert.equal(init.method,"GET");assert.equal(init.redirect,"error");return new Response(); };
  try {
    const url=new URL("/api/resource/Company/test",base);
    url.searchParams.set("fields",'["default_currency"]');
    await read(url,{});
    for(const init of [{method:"PUT"},{method:"POST"},{method:"DELETE"},{body:"write"}])
      await assert.rejects(read(url,init));
    for(const path of ["/api/resource/Company/other","/api/method/frappe.desk.query_report.run","https://example.org"])
      await assert.rejects(read(new URL(path,base),{}));
    url.searchParams.append("fields","*");
    await assert.rejects(read(url,{}));
    assert.equal(calls,1);
  } finally { globalThis.fetch=original; }
});
