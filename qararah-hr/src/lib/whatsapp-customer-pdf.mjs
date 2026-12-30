import PDFDocument from "pdfkit";
import bidiFactory from "bidi-js";
import path from "node:path";
import { setImmediate as yieldLoop } from "node:timers/promises";

const bidi = bidiFactory();
const fonts = path.join(process.cwd(), "public", "fonts");
const ink = "#133e48";
const teal = "#09645f";

// Reorder runs, not individual Arabic letters. Fontkit shapes each run in logical order.
export function visualRuns(text) {
  if (!/\p{Script=Arabic}/u.test(text)) return [text];
  const embedding = bidi.getEmbeddingLevels(text, "rtl");
  const order = bidi.getReorderedIndices(text, embedding);
  const runs = [];
  for (let i = 0; i < order.length;) {
    const first = order[i], level = embedding.levels[first];
    let end = i + 1;
    while (end < order.length && embedding.levels[order[end]] === level) end++;
    const last = order[end - 1];
    runs.push(text.slice(Math.min(first, last), Math.max(first, last) + 1));
    i = end;
  }
  return runs;
}

// PDFKit flushes each page when the next one starts. Only compressed bytes are retained.
/** @param {number[] | null} [landscapeWidths] */
export async function customerPdf(report, landscapeWidths = null) {
  const wide = Boolean(landscapeWidths);
  const bottom = wide ? 543 : 790;
  const size = wide ? 9 : 10;
  const doc = new PDFDocument({ autoFirstPage: false, margin: 0, size: "A4", layout: wide ? "landscape" : "portrait",
    fontLayoutCache: false, bufferPages: false, info: { Title: report.title } });
  const output = [];
  /** @type {Promise<Buffer>} */
  const finished = new Promise((resolve, reject) => {
    doc.on("data", chunk => output.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(output)));
    doc.on("error", reject);
  });
  doc.registerFont("regular", path.join(fonts, "Amiri-Regular.ttf"));
  doc.registerFont("bold", path.join(fonts, "Amiri-Bold.ttf"));
  const opts = { lineBreak: false, features: [] };
  let page = 0, y = 0;
  const left = 25, width = wide ? 792 : 545;
  function line(text, right, top, size, color, bold = false) {
    doc.font(bold ? "bold" : "regular").fontSize(size).fillColor(color);
    const runs = visualRuns(text);
    const widths = runs.map(run => doc.widthOfString(run, opts));
    let x = right - widths.reduce((a,b) => a+b, 0);
    runs.forEach((run, i) => {
      doc.text(run, x, top, opts);
      x += widths[i];
    });
  }
  function wrap(value, max, bold) {
    const text = String(value ?? "—").replace(/\s+/g, " ").trim() || "—";
    doc.font(bold ? "bold" : "regular").fontSize(size);
    const lines = [];
    let current = "";
    const fits = s => doc.widthOfString(s, opts) <= max;
    if (fits(text)) return [text];
    for (const word of text.split(" ")) {
      const next = current ? current + " " + word : word;
      if (fits(next)) { current = next; continue; }
      if (current) lines.push(current);
      if (fits(word)) { current = word; continue; }
      current = "";
      for (const char of word) {
        if (current && !fits(current + char)) { lines.push(current); current = ""; }
        current += char;
      }
    }
    if (current) lines.push(current);
    return lines;
  }
  function begin(title) {
    doc.addPage();
    page++;
    doc.rect(left, 24, width, 42).fill(ink);
    line(report.title, width+13, 29, 16, "#ffffff", true);
    line(report.period, wide ? 202 : 112, 34, 12, "#ffffff");
    line(title, width+23, 74, 14, teal, true);
    doc.rect(left, bottom+10, width, 1).fill("#b8d6d4");
    line("قرارة   ·   للاستخدام الداخلي", width+23, bottom+14, 10, ink);
    line(String(page), 58, bottom+14, 10, ink);
    y = 107;
  }
  async function table(title, columns, rows, overview = false) {
    const fractions = landscapeWidths || (overview ? [24,13,9,19,18,17] : columns.length === 5
      ? [28,18,16,15,23] : [23,16,18,15,13,15]);
    if (columns.length !== fractions.length) throw Error("Unexpected daily report columns");
    const widths = fractions.map(n => width * n / 100);
    const cells = (row, bold = false) => row.map((v,i) => wrap(v, widths[i]-11, bold));
    const header = cells(columns, true);
    function draw(values, count, stripe, bold = false) {
      const height = count * 17 + 8;
      doc.rect(left, y, width, height).fill(bold ? teal : stripe ? "#eaf3f3" : "#f8fafa");
      let x = left + width;
      values.forEach((lines,i) => {
        lines.forEach((v,j) => line(v, x-5, y+3+j*17, size, bold ? "#ffffff" : ink, bold));
        x -= widths[i];
      });
      y += height;
    }
    function heading() { draw(header, Math.max(...header.map(v => v.length)), false, true); }
    // Share the page for short daily sections, keeping the heading with the first row.
    const needed = 36 + 16 + 17 * (Math.max(...header.map(v => v.length)) +
      (rows.length ? Math.max(...cells(rows[0]).map(v => v.length)) : 1));
    if (y + needed > bottom) begin(title);
    else if (!overview) {
      line(title, width+23, y + 7, 14, teal, true);
      y += 36;
    }
    heading();
    for (const [index,row] of rows.entries()) {
      const values = cells(row);
      const n = Math.max(...values.map(v => v.length));
      if (y + n*17 + 8 > bottom) { begin(title); heading(); }
      for (let offset = 0; offset < n;) {
        const count = Math.min(n-offset, Math.floor((bottom-y-8)/17));
        if (count < 1) { begin(title); heading(); continue; }
        draw(values.map(v => v.slice(offset,offset+count)), count, index%2===1);
        offset += count;
      }
      if (index % 24 === 0) await yieldLoop();
    }
  }
  if (wide) {
    const title = report.summary[0];
    begin(title);
    for (const warning of report.summary.slice(1)) {
      for (const part of wrap(warning, width-12, false)) {
        if (y > bottom-24) begin(title);
        line(part, width+23, y, size, ink);
        y += 18;
      }
    }
    await table(title, report.columns, report.rows, true);
    doc.end();
    return finished;
  }
  begin("ملخص الفروع");
  for (const item of report.summary) {
    for (const part of wrap(item, width-12, false)) {
      if (y > 760) begin("ملخص الفروع");
      line(part, 566, y, 10, ink);
      y += 19;
    }
  }
  y += 10;
  await table("ملخص الفروع", report.columns, report.rows, true);
  for (const s of report.sections ?? []) await table(s.title, s.columns, s.rows);
  doc.end();
  return finished;
}
