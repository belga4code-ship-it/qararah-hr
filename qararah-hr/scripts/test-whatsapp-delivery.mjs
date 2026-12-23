import test from "node:test";
import assert from "node:assert/strict";
import { deliverIndependentFiles } from "../src/lib/whatsapp-file-delivery.ts";
import { isRetryPdfCommand } from "../src/lib/whatsapp-report-policy.ts";

test("PDF is created and sent even when Excel creation fails", async () => {
  const sent = [];
  const { delivery, errors } = await deliverIndependentFiles({
    generate: async kind => { if (kind === "excel") throw Error("excel failed"); return kind; },
    send: async file => { sent.push(file); }, record: async () => {},
  });
  assert.deepEqual(sent, ["pdf"]);
  assert.equal(delivery.excel.generate, "failed");
  assert.equal(delivery.pdf.upload_send, "success");
  assert.ok(errors.excel);
});
test("PDF is attempted after Excel send fails and vice versa", async () => {
  for (const failed of ["excel", "pdf"]) {
    const attempted = [];
    const { delivery } = await deliverIndependentFiles({ generate: async kind => kind,
      send: async file => { attempted.push(file); if (file === failed) throw Error("send failed"); }, record: async () => {} });
    assert.deepEqual(attempted, ["excel", "pdf"]);
    assert.equal(delivery[failed].upload_send, "failed");
    assert.equal(delivery[failed === "excel" ? "pdf" : "excel"].upload_send, "success");
  }
});
test("retry command accepts Arabic variants and rejects other text", () => {
  assert.equal(isRetryPdfCommand("إعادة PDF"), true);
  assert.equal(isRetryPdfCommand("اعادة pdf"), true);
  assert.equal(isRetryPdfCommand("إعادة Excel"), false);
});

test("PDF-only reports never create or send Excel", async () => {
  const attempts = [];
  const { delivery, errors } = await deliverIndependentFiles({ kinds: ["pdf"],
    generate: async kind => { attempts.push(kind); return kind; }, send: async () => {}, record: async () => {} });
  assert.deepEqual(attempts, ["pdf"]); assert.equal(delivery.excel.generate, "skipped");
  assert.equal(delivery.pdf.upload_send, "success"); assert.deepEqual(errors, {});
});
