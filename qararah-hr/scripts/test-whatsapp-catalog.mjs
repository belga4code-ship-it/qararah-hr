import test from "node:test";
import assert from "node:assert/strict";
import { isCatalogRequest, parseCatalogRequest, identifyCatalogFile, catalogBranches } from "../src/lib/whatsapp-catalog-policy.ts";

test("prompts for both السبعة variants and accepts either answer", () => {
  assert.equal(parseCatalogRequest("كتالوج السبعة", "sabaa").kind, "ask_sabaa");
  assert.equal(parseCatalogRequest("VIP", "sabaa").branch.id, "sabaa_vip");
  assert.equal(parseCatalogRequest("السيمافرو", "sabaa").branch.id, "sabaa_ceram");
});
test("matches الباك and enforces branch access", () => {
  assert.equal(parseCatalogRequest("كتالوج الباك", "enbaak").branch.id, "enbaak");
  assert.equal(parseCatalogRequest("كتالوج الباك", "gr").kind, "denied");
  assert.equal(parseCatalogRequest("كتالوج VIP", "gr").kind, "denied");
  assert.equal(parseCatalogRequest("كتالوج الباك", "holding").branch.id, "enbaak");
});
test("returns both colors by default, or only requested color", () => {
  assert.deepEqual(parseCatalogRequest("كتالوج التعمير", "tameer").colors, ["white", "black"]);
  assert.deepEqual(parseCatalogRequest("كتالوج التعمير أسود", "tameer").colors, ["black"]);
  assert.deepEqual(parseCatalogRequest("كتالوج التعمير أبيض", "tameer").colors, ["white"]);
});
test("accepts the generated file names for every branch and color", () => {
  for (const branch of catalogBranches) for (const [label, color] of [["أبيض", "white"], ["أسود", "black"]]) {
    const file = identifyCatalogFile(`قرارة — ${branch.label} — كتالوج الخامات — ${label} — 2026-12-23.pdf`);
    assert.equal(file.branch.id, branch.id); assert.equal(file.color, color);
  }
  assert.equal(identifyCatalogFile("other.pdf"), null);
  assert.equal(isCatalogRequest("كتالوج انباك"), true);
  assert.equal(isCatalogRequest("تقرير السبعة"), false);
});
