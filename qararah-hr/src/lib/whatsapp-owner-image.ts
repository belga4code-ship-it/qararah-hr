import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import type { ReportExport } from "./whatsapp-report-export";

const fontfile = join(process.cwd(), "public/fonts/Amiri-Bold.ttf");
const numbers = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const navy = "#102e43", teal = "#006553", red = "#98271d", white = "#ffffff";
const width = 1080;

type Branch = { name: string; sales: number | null; receipts: number | null };

function groups(report: ReportExport, dimension: string) {
  const byCurrency = new Map<string | null, Branch[]>();
  const column = (name: string) => report.columns.indexOf(name);
  for (const row of report.rows) {
    const amount = (name: string) => {
      const value = row[column(name)];
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    };
    const code = row[column("العملة")];
    const currency = typeof code === "string" && /^[A-Z]{3}$/.test(code) ? code : null;
    const branches = byCurrency.get(currency) ?? [];
    branches.push({
      name: String(row[column(dimension)] ?? "").trim() || "فرع غير محدد",
      sales: amount("صافي المبيعات"),
      receipts: amount("المقبوضات"),
    });
    byCurrency.set(currency, branches);
  }
  return byCurrency;
}

function money(value: number | null) {
  return value === null ? "غير متاح" : numbers.format(value);
}

export async function ownerImage(report: ReportExport): Promise<Buffer> {
  const layers: OverlayOptions[] = [];
  const shapes: string[] = [];
  function box(x: number, y: number, w: number, h: number, color: string, radius = 0) {
    shapes.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${color}"/>`);
  }

  // Pango shapes RTL text with the shipped font even on hosts without Arabic fonts.
  function renderText(value: string, w: number, size: number, color: string, multiline = false) {
    const escaped = value.replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    const text = `<span foreground="${color}">${escaped}</span>`;
    return sharp({ text: {
      text, font: `Amiri Bold ${size}`, fontfile, rgba: true,
      ...(multiline ? { width: w, align: "center" as const } : {}),
    } })
      .resize({ width: w, height: multiline ? undefined : Math.round(size * 1.25), fit: "inside", withoutEnlargement: true })
      .png().toBuffer({ resolveWithObject: true });
  }
  function place({ data, info }: Awaited<ReturnType<typeof renderText>>, x: number, y: number) {
    layers.push({ input: data, left: Math.round(x - info.width / 2), top: Math.round(y - info.height / 2) });
  }

  async function label(value: string, x: number, y: number, w: number, size: number, color = navy) {
    place(await renderText(value, w, size, color), x, y);
  }

  const monthly = report.columns.includes("الشهر") && !report.columns.includes("الفرع");
  const dimension = monthly ? "الشهر" : "الفرع";
  const [from, to] = report.period.split(" – ");
  const range = to && to !== from;
  box(0, 0, width, 192, navy);
  box(0, 192, width, 10, "#e8b850");
  await label(monthly ? "آخر 6 شهور" : "تقرير الفروع", 800, 94, 490, 100, white);
  if (range) {
    await label("من", 453, 55, 92, 56, white);
    await label(from, 210, 55, 350, 65, white);
    await label("إلى", 453, 135, 92, 56, white);
    await label(to, 210, 135, 350, 65, white);
  } else {
    await label(from || "التاريخ غير متاح", 260, 96, 460, 86, white);
  }

  let y = 202;
  async function banner(message: string) {
    box(0, y, width, 118, "#ffedbf");
    await label(message, 540, y + 59, 1000, 68, "#673400");
    y += 118;
  }
  if (report.title === "بيانات تجريبية") await banner(report.title);
  if (!report.rows.length) await banner("لا توجد بيانات للفروع");
  else if (report.summary.some(line => line.startsWith("بيانات جزئية")))
    await banner("بيانات جزئية • بعض التفاصيل غير متاحة");

  for (const [currency, branches] of groups(report, dimension)) {
    y += 32;
    if (currency) {
      box(32, y, 1016, 132, teal, 24);
      await label(monthly ? "حسب الشهر" : "إجمالي الفروع", 787, y + 66, 470, 78, white);
      await label(currency === "LYD" ? "دينار ليبي" : currency, 312, y + 66, 490, 82, white);
      y += 132;
      if (!monthly) for (const [key, title] of [["sales", "صافي المبيعات"], ["receipts", "المقبوضات"]] as const) {
        const values = branches.flatMap(branch => branch[key] ?? []);
        const total = values.length ? values.reduce((a, b) => a + b, 0) : null;
        const partial = values.length < branches.length;
        box(32, y, 1016, partial ? 246 : 178, white);
        await label(title, 817, y + 88, 415, 87);
        await label(money(total), 320, y + 88, 532, 128, total === null || total < 0 ? red : teal);
        y += 178;
        if (partial) {
          await label(`البيانات المتاحة من ${values.length} من أصل ${branches.length} فروع`, 540, y + 16, 980, 56, red);
          y += 68;
        }
        box(64, y - 2, 952, 2, "#cad9db");
      }
    } else {
      // Even two missing currency codes may represent different monetary units.
      await banner("عملة غير معروفة • خارج الإجماليات");
    }

    y += 26;
    box(32, y, 1016, 132, navy, 20);
    await label(dimension, 887, y + 66, 284, 74, white);
    await label("صافي المبيعات", 547, y + 66, 334, 72, white);
    await label("المقبوضات", 200, y + 66, 303, 72, white);
    y += 132;
    for (const [i, branch] of branches.entries()) {
      const name = await renderText(branch.name, 290, branch.name.length > 9 ? 60 : 74, navy, true);
      const rowHeight = Math.max(150, name.info.height + 36);
      box(32, y, 1016, rowHeight, i % 2 ? "#e1efed" : white);
      place(name, 887, y + rowHeight / 2);
      for (const [value, x] of [[branch.sales, 547], [branch.receipts, 200]] as const) {
        await label(money(value), x, y + rowHeight / 2, 312, 84, value === null || value < 0 ? red : navy);
      }
      y += rowHeight;
    }
  }
  const height = Math.max(y + 42, 1350);
  const background = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#eff4f5"/>${shapes.join("")}</svg>`);
  return sharp(background).composite(layers).png().toBuffer();
}
