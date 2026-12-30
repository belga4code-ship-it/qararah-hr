import sharp, { type OverlayOptions } from "sharp";
import { join } from "node:path";
import type { ReportExport } from "./whatsapp-report-export";

const images = new WeakMap<ReportExport, Promise<Buffer>>();
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
const ink = "#122f45", teal = "#006b5a", white = "#ffffff", red = "#ad3429";
const fontfile = join(process.cwd(), "public/fonts/Amiri-Bold.ttf");

export function paymentBand(days: number | null | undefined) {
  if (days == null) return { fill: "#edf1f5", text: "#526170" };
  if (days <= 30) return { fill: "#d3f5df", text: "#076335" };
  if (days <= 60) return { fill: "#ffe577", text: "#614900" };
  if (days <= 90) return { fill: "#dc252c", text: white };
  return { fill: "#790c22", text: white };
}

export function debtImage(report: ReportExport) {
  let result = images.get(report);
  if (!result) {
    result = render(report);
    images.set(report, result);
    result.catch(() => images.delete(report));
  }
  return result;
}

export async function debtPages(report: ReportExport) {
  const pages = [await debtImage(report)];
  if (report.debts) for (let offset = 0; offset < report.rows.length; offset += 10)
    pages.push(await render(report, offset));
  return pages;
}

export async function expandedDebtPdf(report: ReportExport) {
  const { debtPdf } = await import("./whatsapp-debt-pdf.mjs");
  return debtPdf(report, paymentBand, fontfile, join(process.cwd(), "public/qararah-mark.jpeg"));
}

async function render(report: ReportExport, offset?: number) {
  const visible = report.rows;
  const actual = report.key === "actual_debt_preview";
  const width = actual ? 2048 : 1600, height = actual ? 1350 : offset === undefined ? 623 + 82 * visible.length : 2263;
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
  if (actual) {
    await label(report.title, 1500, 65, 980, 52, teal);
    await label(report.period+"  |  "+report.summary[0], 510, 65, 960, 37);
    const widths = [76,490,260,215,225,215,248,255];
    async function row(values: (string | number | null)[], y: number, heading = false) {
      let x = width-32;
      for (const [i,value] of values.entries()) {
        await label(String(value ?? "—"), x-widths[i]/2, y, widths[i]-15, heading ? 35 : 34,
          heading ? white : i === 6 ? teal : ink);
        x -= widths[i];
      }
    }
    box(32,120,width-64,64,ink);
    await row(["#", "العميل", "المجموعة", "دين أول السنة", "المشتريات", "المقبوض", "المديونية", "آخر سند قبض"],152,true);
    for (const [i,r] of visible.entries()) {
      const y = 184+i*54;
      box(32,y,width-64,54,i%2 ? "#f0f6f7" : white);
      box(287,y,248,53,"#e1f2ed");
      await row([i+1,r[1],r[2],r[3],r[4],r[5],r[6],r[8]],y+27);
    }
    await label("أعلى "+visible.length+" حسب المديونية  ·  المبالغ مقربة لأقرب وحدة  ·  للتفاصيل أرسل PDF",1024,1304,1940,37,teal);
    const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`);
    return sharp(svg).composite(layers).png().toBuffer();
  }
  const logo = await sharp(join(process.cwd(), "public/qararah-mark.jpeg")).resize(156, 156).png().toBuffer();
  layers.push({ input: logo, left: 62, top: 47 });
  await label("قرارة 365   |   " + report.branch, 1210, 72, 675, 46, teal);
  await label(report.title, 1210, 165, 675, 83);
  await label(report.period, 536, 99, 558, 39);
  await label("الحد الأدنى  1,000  " + (new Set(report.rows.map(r => r[1])).size === 1 ? report.rows[0][1] : "بعملة الحساب"), 536, 165, 560, 38, teal);
  const exact = (v: number | null) => v === null ? "غير متاح" : number.format(v);
  const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  if (offset !== undefined && report.debts) {
    box(32, 232, 1536, 68, ink);
    await label("مطابقة الأرصدة   |   الأرقام بعملة الحساب   |   " + (offset / 10 + 1), 800, 266, 1480, 39, white);
    for (let i = offset; i < Math.min(offset + 10, report.rows.length); i++) {
      const d = report.debts[i];
      const [name, currency, open, sales, cash, end] = report.rows[i];
      const y = 304 + (i - offset) * 180;
      box(32, y, 1536, 179, i % 2 ? "#f1f6f8" : white);
      await label((i+1) + " · " + name + "   " + currency, 1170, y+27, 760, 36, teal);
      await label("آخر قبض " + (d.lastPayment ?? "غير متاح") + "   |   آخر شراء " + (d.lastPurchase ?? "غير متاح"), 410, y+27, 715, 31);
      const values = [
        ["دين البداية",open],["المشتريات",sales],["المقبوض",cash],["دين النهاية",end],["الفرق المبسط",d.difference],
        ["سداد الكشف",d.paid],["المرتجعات",d.returned],["غير مصنّف",d.other],["فرق الترحيل",d.continuity],["تغيّر الدائن",d.closingCredit-d.openingCredit],
      ] as const;
      for (const [j,[key,value]] of values.entries()) {
        const x = 1410 - (j % 5) * 305;
        const line = y + 68 + Math.floor(j/5) * 62;
        await label(key, x, line, 280, 26, "#456274");
        await label(exact(value as number | null), x, line+31, 286, 32, j===4 && Math.abs(d.difference ?? 0) >= 0.001 ? red : ink);
      }
    }
    await label("الفرق المبسط = دين النهاية − (دين البداية + المشتريات − المقبوض).",800,2140,1490,34,teal);
    await label("يساوي المقبوض ناقص سداد الكشف والمرتجعات، مع إضافة غير المصنّف وفرق الترحيل وتغيّر الدائن.",800,2186,1500,31);
    await label("الحركات غير المصنّفة تحتاج مراجعة المستندات. فرق الترحيل يعكس اختلاف إغلاق الشهر وافتتاح الشهر التالي.",800,2229,1500,29);
  } else {
    const single = new Set(report.rows.map(row => row[1])).size === 1;
    const figures = report.rows.map(r => Number(r[5]));
    const known = report.rows.every(r => r[4] !== null);
    const cards = [
      ["إجمالي القائمة", single ? whole.format(figures.reduce((a,b)=>a+b,0)) : "حسب العملة"],
      ["أعلى دين", whole.format(figures[0]) + " " + report.rows[0][1]],
      ["دون قبض", known ? String(report.rows.filter(r => r[4] === 0).length) : "غير متاح"],
      ["دون شراء أو قبض", known ? String(report.rows.filter(r => r[4] === 0 && r[3] === 0).length) : "غير متاح"],
    ];
    for (const [i, [key, value]] of cards.entries()) {
      const x = 1376 - i*384;
      box(x-190,223,380,112,"#e6f3ee");
      await label(key,x,250,358,32,teal);
      await label(value,x,302,360,46);
    }
    const centers = [1280, 932, 733, 536, 333, 131];
    const widths = [428, 234, 156, 178, 185, 187];
    const headers = ["الزبون", "آخر دفعة", "دين البداية", "المشتريات", "المقبوض", "المتبقي"];
    box(32, 344, 1536, 68, ink);
    for (const [i, title] of headers.entries()) await label(title, centers[i], 378, widths[i], 39, white);
    await label("#",1534,378,50,34,white);
    for (const [line, row] of visible.entries()) {
      const index = line;
      const y = 412 + line * 82;
      const d = report.debts?.[index];
      const days = d?.days;
      const { fill, text: tone } = paymentBand(days);
      box(32,y,1536,82,index % 2 ? "#f2f6f9" : white);
      box(811,y,242,81,fill);
      if (index < 5) box(32,y,199,82,"#fff0ed");
      box(32,y+81,1536,1,"#d6e2e7");
      await label(String(index+1),1534,y+41,52,36,index<5 ? red : ink);
      await label(String(row[0]) + (single ? "" : " · " + row[1]),centers[0],y+41,widths[0],41,ink,true);
      if (days == null) await label("غير متاح",centers[1],y+41,widths[1],31,tone);
      else {
        await label(d!.lastPayment!,centers[1],y+23,widths[1],34,tone);
        await label(days === 0 ? "اليوم" : "منذ " + days + " يوم",centers[1],y+60,widths[1],29,tone);
      }
      for (let i=2;i<6;i++) {
        const cell = row[i];
        const color = i===4 ? (cell ? teal : "#667886") : i===5 && index<5 ? red : ink;
        await label(typeof cell === "number" ? whole.format(cell) : "غير متاح",centers[i],y+41,widths[i],i===5 ? 48 : 44,color);
      }
    }
    const bottom = 420 + visible.length * 82;
    box(32,bottom,1536,75,teal);
    await label("إجمالي القائمة",1350,bottom+37,398,40,white);
    const totals = new Map<string,number>();
    for (const row of report.rows) totals.set(String(row[1]), (totals.get(String(row[1])) ?? 0) + Number(row[5]));
    await label(Array.from(totals,([unit,total])=>unit+"   "+whole.format(total)).join("   |   "),565,bottom+37,1030,44,white);
    await label("آخر دفعة حسب إيصالات القبض المعتمدة. المدة منذ آخر قبض لا تعني مدة تأخر الفاتورة.",800,bottom+109,1490,32);
    await label("الأرقام مقربة لأقرب وحدة. أرسل رقم الترتيب للقيم الدقيقة والفروقات.",800,bottom+148,1490,30,teal);
  }
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`);
  return sharp(svg).composite(layers).png().toBuffer();
}
