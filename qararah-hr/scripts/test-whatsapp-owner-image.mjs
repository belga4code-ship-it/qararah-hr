import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";
import { ownerImage } from "../src/lib/whatsapp-owner-image.ts";

const sample = {
  key: "executive", branchId: "demo", branch: "الفروع التجريبية",
  title: "بيانات تجريبية", period: "2026-03-18", source: "demo",
  updatedAt: "2026-03-18T18:00:00Z", summary: ["بيانات جزئية • الغروب"],
  columns: ["الفرع", "العملة", "صافي المبيعات", "الصافي السابق", "النمو", "المقبوضات"],
  rows: [
    ["الواحة", "LYD", 48500, 41000, null, 36200],
    ["الشروق", "LYD", 36750, 32000, null, 28900],
    ["الغروب", "LYD", 22750, 22000, null, null],
    ["الحدائق", "LYD", 18100, 16500, null, 14250],
  ],
};

test("portrait PNG reads named columns and ignores customer and item sections", async () => {
  const png = await ownerImage(sample);
  const { format, width, height } = await sharp(png).metadata();
  assert.equal(format, "png");
  assert.ok(height > width && width >= 1080);
  assert.deepEqual(png, await ownerImage({
    ...sample, key: "center_sales", period: sample.period + " – " + sample.period,
    columns: sample.columns.toReversed(), rows: sample.rows.map(row => row.toReversed()),
    sections: [{ columns: sample.columns, rows: sample.rows }],
  }));
  if (process.argv.includes("--preview")) await writeFile("/tmp/owner-preview.png", png);
});

const render = rows => ownerImage({ ...sample, title: "تقرير", summary: [],
  columns: ["الفرع", "العملة", "صافي المبيعات", "المقبوضات"], rows });
const totals = png => sharp(png).extract({ left: 32, top: 366, width: 1016, height: 356 }).raw().toBuffer();

test("only same-currency amounts contribute to each displayed total", async () => {
  const mixed = await render([
    ["أ", "LYD", 100, 30], ["ب", "LYD", -10.125, 0], ["ج", "USD", 505, 400],
    ["د", null, 100, 555], ["هـ", "?", 20, 35],
  ]);
  const expected = await render([["أ", "LYD", 89.875, 30]]);
  assert.deepEqual(await totals(mixed), await totals(expected));
  assert.ok((await sharp(mixed).metadata()).height > (await sharp(expected).metadata()).height);
});

test("unavailable differs from zero, malformed codes and nonfinite amounts are missing", async () => {
  const missing = await render([["أ & <ب>", "LYD", null, null]]);
  assert.deepEqual(missing, await render([["أ & <ب>", "LYD", NaN, Infinity]]));
  assert.notDeepEqual(missing, await render([["أ & <ب>", "LYD", 0, 0]]));
  assert.deepEqual(await render([["أ", null, 1, 2]]), await render([["أ", "lyd", 1, 2]]));
  assert.equal((await sharp(await render([])).metadata()).format, "png");
});
