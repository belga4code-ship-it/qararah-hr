import { debtDisplay } from "@/lib/command-details";
import type { Range } from "@/lib/sales-command";
export type Sheet = { name: string; headers: string[]; rows: (string | number | null)[][] };
export async function download(
  kind: "pdf" | "xlsx",
  sheets: Sheet[],
  range: Range,
  title: string,
  report = "مركز قيادة المبيعات",
  debt = false,
) {
  const heading = report + " · " + title;
  const dates = range.from + " — " + range.to;
  let blob: Blob;
  if (kind === "xlsx") {
    const Excel = (await import("exceljs")).default;
    const book = new Excel.Workbook();
    for (const table of sheets) {
      const sheet = book.addWorksheet(table.name, { views: [{ rightToLeft: true, state: "frozen", ySplit: 3 }] });
      if (debt) {
        sheet.pageSetup = {
          paperSize: 9,
          orientation: "landscape",
          fitToPage: true,
          fitToWidth: 1,
          fitToHeight: 0,
          printTitlesRow: "1:3",
        };
      }
      sheet.addRow([heading]);
      sheet.addRow([dates]);
      sheet.addRow(table.headers);
      sheet.addRows(table.rows);
      sheet.columns.forEach((col, i) => {
        col.width = table.headers.length === 1 ? 95 : i === 0 ? 36 : 24;
        col.alignment = { wrapText: true, vertical: "middle" };
        if (debt && table.headers.length === 13)
          col.width = [16, 34, 22, 15, 16, 15, 16, 21, 17, 15, 11, 17, 15][i];
        col.numFmt = debt ? "#,##0" : "#,##0.00#";
      });
      for (const n of [1, 2]) if (table.headers.length > 1) sheet.mergeCells(n, 1, n, table.headers.length);
      sheet.getRow(3).eachCell((cell) => {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF104457" } };
        cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
      });
    }
    blob = new Blob([await book.xlsx.writeBuffer()], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  } else {
    const response = await fetch("/api/qararah365/command/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        heading,
        dates,
        sheets: debt ? sheets.map((s) => ({ ...s, rows: s.rows.map((r) => r.map(debtDisplay)) })) : sheets,
      }),
    });
    if (!response.ok) throw Error("PDF export failed");
    blob = await response.blob();
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "Qararah-365-" + report + "-" + range.from + "-" + range.to + "." + kind;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
