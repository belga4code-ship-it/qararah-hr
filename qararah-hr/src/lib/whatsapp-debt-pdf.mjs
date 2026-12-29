import PDFDocument from "pdfkit";
import { setImmediate as yieldLoop } from "node:timers/promises";
import { visualRuns } from "./whatsapp-customer-pdf.mjs";

// Draw the same layout as the phone image directly into the PDF, one page at a time.
export async function debtPdf(report, drawPage, font, logo) {
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, size: "A4",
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
  const canvas = {
    box(x,y,w,h,color) { doc.rect(x,y,w,h).fill(color); },
    logo() { doc.image(logo,62,47,{width:156,height:156}); },
    label(value,center,y,width,size,color) {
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
  };
  for (let start = 0; start < report.rows.length; start += 20) {
    doc.addPage().scale(doc.page.width / 1600);
    await drawPage(start,canvas);
    await yieldLoop();
  }
  doc.end();
  return finished;
}
