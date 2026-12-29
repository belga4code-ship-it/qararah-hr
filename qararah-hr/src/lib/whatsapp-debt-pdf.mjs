import PDFDocument from "pdfkit";
import { setImmediate as yieldLoop } from "node:timers/promises";
import { visualRuns } from "./whatsapp-customer-pdf.mjs";

// Draw twenty accounts per landscape page, keeping each row on one line.
export async function debtPdf(report, paymentBand, font, logo) {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, size: "A4", layout: "landscape",
    fontLayoutCache: false, info: { Title: report.title } });
  const chunks = [];
  /** @type {Promise<Buffer>} */
  const finished = new Promise((resolve, reject) => {
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.font(font);
  const opts = { lineBreak: false, features: [], baseline: "middle" };
  const ink = "#122f45", teal = "#006b5a", white = "#ffffff";
  const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });
  const fmt = n => Number.isFinite(n) ? number.format(n) : "غير متاح";
  const box = (x,y,w,h,color) => doc.rect(x,y,w,h).fill(color);
  function label(text,center,y,width,size,color = ink) {
      const value = String(text).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, " ").trim() || "—";
      doc.fontSize(size).fillColor(color);
      const runs = visualRuns(value);
      const widths = runs.map(run => doc.widthOfString(run,opts));
      const total = widths.reduce((a,b)=>a+b,0);
      const ratio = Math.min(1,width / (total || 1));
      doc.fontSize(size * ratio);
      let x = center - total * ratio / 2;
      runs.forEach((run,i) => {
        doc.text(run,x,y,opts);
        x += widths[i] * ratio;
      });
  }
  const totals = new Map();
  for (const row of report.rows) totals.set(row[1],(totals.get(row[1]) ?? 0) + row[5]);
  const balances = Array.from(totals, ([unit,total]) => unit + "  " + fmt(total)).join("   |   ");
  const count = field => report.rows.reduce((sum,_,i) => sum + (report.debts?.[i]?.[field] ?? NaN),0);
  const cards = [
    ["إجمالي المتبقي", balances], ["عدد الفواتير", fmt(count("invoiceCount"))],
    ["عدد سندات القبض", fmt(count("receiptCount"))], ["دون قبض", report.rows.every(r=>r[4] !== null)
      ? fmt(report.rows.filter(r=>r[4] === 0).length) : "غير متاح"],
  ];
  const headings = ["المتبقي","المقبوض","عدد السندات","المشتريات","عدد الفواتير","دين البداية","آخر دفعة","الزبون","#"];
  const widths = [186,170,126,174,122,172,226,326,50];
  const centers = widths.map((w,i) => 24 + widths.slice(0,i).reduce((a,b)=>a+b,0) + w/2);
  for (let start = 0; start < report.rows.length; start += 20) {
    doc.addPage().scale(doc.page.width / 1600);
    box(0,0,1600,8,teal);
    doc.image(logo,25,16,{width:64,height:64});
    label(report.title,1376,48,390,44);
    label("قرارة 365   |   " + report.branch,905,48,512,30,teal);
    label(report.period,352,34,480,26);
    label("الحد الأدنى  1,000  بعملة الحساب",352,66,480,21,teal);
    cards.forEach(([title,value],i) => {
      const x = 24 + (3-i)*388;
      box(x,89,385,63,"#e7f4ef");
      label(title,x+192,104,372,20,teal);
      label(value,x+192,135,372,27);
    });
    box(24,158,1552,42,ink);
    headings.forEach((title,i)=>label(title,centers[i],179,widths[i]-8,22,white));
    const rows = report.rows.slice(start,start+20);
    rows.forEach(([name,unit,opening,sales,cash,end],i) => {
      const rank = start+i, y = 200+i*42;
      const detail = report.debts?.[rank];
      const band = paymentBand(detail?.days);
      box(24,y,1552,42,i%2 ? "#f0f5f8" : white);
      box(centers[6]-113,y,226,41,band.fill);
      if (rank < 5) box(24,y,186,41,"#fff0ed");
      const date = detail?.days == null ? "غير متاح" : detail.lastPayment + "  ·  " + detail.days + " يوم";
      const cells = [fmt(end),fmt(cash),fmt(detail?.receiptCount),fmt(sales),fmt(detail?.invoiceCount),
        fmt(opening),date,totals.size === 1 ? name : name + " · " + unit,rank+1];
      cells.forEach((value,j) => {
        const color = j === 6 ? band.text : j === 1 ? teal : (j === 0 || j === 8) && rank < 5 ? "#ad3429" : ink;
        label(value,centers[j],y+21,widths[j]-12,j === 6 ? 20 : j === 0 ? 25 : 22,color);
      });
      box(24,y+41,1552,1,"#d6e2e7");
    });
    box(24,1046,1552,40,teal);
    label("إجمالي القائمة كاملة   ·   " + report.rows.length + " حساب",1325,1066,485,23,white);
    label(balances,759,1066,602,24,white);
    label("صفحة " + (start/20+1) + " من " + Math.ceil(report.rows.length/20),170,1066,280,22,white);
    label("الفواتير المعتمدة دون المرتجعات وسندات القبض خلال الفترة. الأيام محسوبة منذ آخر دفعة وليست عمر الفاتورة.",800,1106,1540,20,teal);
    await yieldLoop();
  }
  doc.end();
  return finished;
}
