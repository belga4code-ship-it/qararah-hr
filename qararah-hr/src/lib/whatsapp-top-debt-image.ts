import sharp, { type OverlayOptions } from "sharp";
import { join } from "node:path";
import type { ReportExport } from "./whatsapp-report-export";

const images = new WeakMap<ReportExport, Promise<Buffer>>();
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const ink = "#122f45", teal = "#006b5a", white = "#ffffff", red = "#ad3429";
const fontfile = join(process.cwd(), "public/fonts/Amiri-Bold.ttf");

export function debtImage(report: ReportExport) {
  let result = images.get(report);
  if (!result) {
    result = render(report);
    images.set(report, result);
    result.catch(() => images.delete(report));
  }
  return result;
}

async function render(report: ReportExport) {
  const width = 1600, height = 583 + 84 * report.rows.length;
  const shapes: string[] = [], layers: OverlayOptions[] = [];
  function box(x: number, y: number, w: number, h: number, fill: string) {
    shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`);
  }
  async function label(value: string, center: number, y: number, w: number, size: number, color = ink, wrap = false) {
    const clean = value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, " ").trim() || "—";
    const text = clean.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const { data, info } = await sharp({ text: {
      text: `<span foreground="${color}">${text}</span>`, font: `Amiri Bold ${size}`, fontfile, rgba: true,
      ...(wrap ? { width: w, align: "center" as const, wrap: "word-char" as const } : {}),
    } }).resize({ width: w, height: wrap ? 74 : Math.ceil(size * 1.32), fit: "inside", withoutEnlargement: true })
      .png().toBuffer({ resolveWithObject: true });
    layers.push({ input: data, left: Math.round(center - info.width / 2), top: Math.round(y - info.height / 2) });
  }
  box(0, 0, width, height, white);
  box(0, 0, width, 16, teal);
  const logo = await sharp(join(process.cwd(), "public/qararah-mark.jpeg")).resize(156, 156).png().toBuffer();
  layers.push({ input: logo, left: 62, top: 47 });
  await label("قرارة 365   |   " + report.branch, 1210, 72, 675, 46, teal);
  await label(report.title, 1210, 165, 675, 83);
  await label(report.period, 536, 99, 558, 39);
  await label("الحد الأدنى  1,000  بعملة الحساب", 536, 165, 560, 38, teal);
  const centers = [1290, 1015, 844, 621, 392, 151];
  const widths = [392, 112, 198, 209, 212, 226];
  box(32, 238, 1536, 80, ink);
  for (const [i, title] of report.columns.entries()) await label(title, centers[i], 278, widths[i], 40, white);
  await label("#", 1532, 278, 50, 36, white);
  for (const [index, row] of report.rows.entries()) {
    const y = 318 + index * 84;
    box(32, y, 1536, 84, index % 2 ? "#f2f6f9" : white);
    if (index < 5) box(32, y, 238, 84, "#fff0ed");
    box(32, y + 83, 1536, 1, "#d6e2e7");
    await label(String(index + 1), 1532, y + 42, 52, 36, index < 5 ? red : ink);
    for (const [i, cell] of row.entries()) {
      const value = typeof cell === "number" ? number.format(cell) : cell ?? "غير متاح";
      await label(value, centers[i], y + 42, widths[i], [35, 31, 39, 39, 39, 44][i],
        i === 4 ? teal : i === 5 && index < 5 ? red : ink, i === 0);
    }
  }
  const bottom = 334 + report.rows.length * 84;
  box(32, bottom, 1536, 106, teal);
  await label("إجمالي ديون القائمة", 1330, bottom + 53, 420, 45, white);
  await label(report.summary.join("     |     "), 568, bottom + 53, 1010, 49, white, true);
  await label("المقبوض من إيصالات القبض المعتمدة. المتبقي من كشف الحساب بعد المرتجعات والتسويات.", 800, bottom + 157, 1510, 36);
  await label("ERPNext   •   قرارة 365   •   للاستخدام الداخلي", 800, bottom + 210, 1480, 31, teal);
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`);
  return sharp(svg).composite(layers).png().toBuffer();
}
