import assert from "node:assert/strict";
import { customerPdf } from "../src/lib/whatsapp-customer-pdf.mjs";

const count = Number(process.env.PDF_TEST_ROWS || 205);
const pdf = await customerPdf({
  title: "تقرير تجريبي", period: "2026-12-27", summary: ["ملخص تجريبي 7 من 7"],
  columns: ["الفرع","المشترون","جدد","فواتير البيع","القبض","عملاء 30 يوم وأكثر"],
  rows: [["الرئيسي",121,5,"1,234 LYD","330 LYD",50]],
  sections: [{
    title: "فواتير مفتوحة", columns: ["العميل","الفرع","الفاتورة","تاريخ البيع","الأيام","المتبقي"],
    rows: Array.from({length:count}, (_,i)=>["شركة تجريبية للرخام ومواد البناء "+i,"وادي الربيع",
      "INV-2026-"+i,"2026-01-01",i+91,"2,345.90 LYD"])
  }]
});
assert.equal(pdf.subarray(0,5).toString(), "%PDF-");
assert.ok(pdf.subarray(-12).toString().includes("%%EOF"));
const pages = pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length;
assert.ok(pages >= 1 + Math.ceil(count/26));
console.log({rows:count,pages,bytes:pdf.length,peakKiB:process.resourceUsage().maxRSS});

// A quiet day must not allocate a separate page for every small section.
const compact = await customerPdf({
  title: "حركة العملاء والتحصيل", period: "2026-12-27", summary: ["ملخص تجريبي"],
  columns: ["الفرع","المشترون","جدد","فواتير البيع","القبض","فواتير للمتابعة"],
  rows: [["الرئيسي",1,1,"100 LYD","40 LYD",0]],
  sections: ["أول شراء في الفرع","سندات قبض العملاء"].map(title => ({
    title, columns: ["العميل","الفرع","الرقم","القيمة","التاريخ"],
    rows: [["عميل تجريبي","الرئيسي","A-1","40 LYD","2026-12-27"]]
  }))
});
assert.equal(compact.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length, 1);
