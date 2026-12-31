import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { serializeReport } from "./whatsapp-report-queue";
import type { InvoiceSummary } from "./invoice-reminders";

const fontfile = join(process.cwd(), "public/fonts/Amiri-Bold.ttf");
const navy = "#102f43",
  green = "#006958",
  muted = "#476073",
  white = "#ffffff";
const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

export function invoiceImage(summary: InvoiceSummary) {
  return serializeReport(async () => {
    const layers: OverlayOptions[] = [],
      shapes: string[] = [];
    const lyd = summary.balances.length === 1 && summary.balances[0].unit === "LYD";
    const money = (row: Pick<InvoiceSummary, "balances">) =>
      row.balances.map(({ unit, value }) => numbers.format(value) + (lyd ? "" : " " + unit)).join("   /   ");
    const W = 1080,
      H = 568 + summary.rows.length * 154;
    function box(x: number, y: number, w: number, h: number, c: string, r = 0) {
      shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`);
    }
    async function text(
      value: string | number,
      x: number,
      y: number,
      size: number,
      color = navy,
      num = false,
      width = 1020,
    ) {
      const escaped = String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
      const { data, info } = await sharp({
        text: {
          text: '<span foreground="' + color + '">' + escaped + "</span>",
          font: (num ? "DejaVu Sans Bold " : "Amiri Bold ") + size,
          fontfile,
          rgba: true,
        },
      })
        .resize({ width, height: Math.round(size * 1.25), fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer({ resolveWithObject: true });
      layers.push({ input: data, left: Math.round(x - info.width / 2), top: Math.round(y - info.height / 2) });
    }
    box(0, 0, W, H, "#f1f6f6");
    box(0, 0, W, 166, navy);
    box(0, 0, W, 11, green);
    await text("متابعة التحصيل  •  " + summary.branch, 733, 68, 53, white, false, 630);
    await text(
      (summary.test ? "عيّنة الاختبار" : "فواتير هذه الرسالة") + "  ·  عمر الفاتورة من تاريخ الإصدار",
      733,
      126,
      30,
      "#bee5de",
      false,
      630,
    );
    await text(summary.today.split("-").reverse().join(" / "), 204, 92, 32, white, true, 350);
    box(38, 193, 1004, 184, white, 24);
    await text(summary.test ? "المتبقي على فواتير العيّنة" : "المتبقي على فواتير الرسالة", 770, 238, 36, muted);
    await text(money(summary), lyd ? 819 : 770, 311, 63, green, true, lyd ? 385 : 492);
    if (lyd) await text("د.ل", 577, 315, 38, green);
    box(505, 228, 2, 117, "#d5e4e4");
    for (const [x, n, s] of [
      [389, summary.customers, "الزبائن"],
      [162, summary.invoices, "الفواتير"],
    ] as const) {
      await text(n, x, 262, 52, navy, true);
      await text(s, x, 324, 36, muted);
    }
    for (const [x, label] of [
      [898, "عمر الفاتورة"],
      [628, "الزبائن"],
      [446, "الفواتير"],
      [183, lyd ? "المتبقي بالدينار" : "المتبقي بالعملة"],
    ] as const)
      await text(label, x, 429, 33, muted);
    for (const [i, row] of summary.rows.entries()) {
      const { age, label, customers, invoices } = row;
      const [ink, bg] =
        age === 15 ? ["#006552", "#def5ed"] : age === 30 ? ["#99500b", "#fff0d8"] : ["#a42c38", "#ffebec"];
      const y = 468 + i * 154;
      box(38, y, 1004, 136, white, 20);
      box(761, y + 10, 270, 116, bg, 16);
      await text(age + " يومًا", 896, y + 45, 40, ink, false, 240);
      await text(label, 896, y + 95, 31, ink, false, 240);
      await text(customers, 628, y + 68, 43, navy, true);
      await text(invoices, 446, y + 68, 43, navy, true);
      await text(money(row), 183, y + 68, 43, ink, true, 270);
    }
    await text("قد يظهر الزبون في أكثر من فترة، ويُحسب مرة واحدة في إجمالي الزبائن.", 540, H - 63, 31, muted);
    const src = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${shapes.join("")}</svg>`,
    );
    return sharp(src).composite(layers).png().toBuffer();
  });
}
