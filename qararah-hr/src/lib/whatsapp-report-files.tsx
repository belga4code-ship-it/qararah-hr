/* eslint-disable jsx-a11y/alt-text -- React PDF Image has no alt prop. */
import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { Document, Font, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { ReportCell, ReportExport } from "./whatsapp-report-export";
import { reportFileBase, formatWhatsAppNumber, wholeReportNumber, formatAuditDifference } from "./whatsapp-report-export";

const fontDirectory = path.join(process.cwd(), "public", "fonts");
Font.register({ family: "Amiri", fonts: [
  { src: path.join(fontDirectory, "Amiri-Regular.ttf"), fontWeight: 400 },
  { src: path.join(fontDirectory, "Amiri-Bold.ttf"), fontWeight: 700 },
] });
Font.registerHyphenationCallback(word => [word]);
const logo = { data: readFileSync(path.join(process.cwd(), "public", "qararah-mark.jpeg")), format: "jpg" as const };
const number = { format: formatWhatsAppNumber };
const display = (cell: ReportCell) => typeof cell === "number" ? number.format(cell) : cell ?? "—";
const arabicDates = (value: string) => value.replace(/\d{4}-\d{2}-\d{2}/g, date =>
  new Intl.DateTimeFormat("ar-LY", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`)));
const arabicTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? arabicDates(value) :
    new Intl.DateTimeFormat("ar-LY", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Tripoli" }).format(date);
};

const styles = StyleSheet.create({
  page: { padding: 30, paddingBottom: 44, fontFamily: "Amiri", fontSize: 10, color: "#173f4c" },
  header: { flexDirection: "row-reverse", alignItems: "center", gap: 12, borderBottomWidth: 2,
    borderBottomColor: "#176e65", paddingBottom: 10, marginBottom: 12 },
  logo: { width: 43, height: 43 },
  brand: { textAlign: "right", color: "#176e65", fontSize: 9 },
  title: { textAlign: "right", fontSize: 20, fontWeight: 700 },
  metadata: { textAlign: "right", marginBottom: 4, color: "#526777" },
  summary: { marginTop: 12, marginBottom: 10, padding: 10, backgroundColor: "#edf6f4", borderRadius: 5 },
  summaryLine: { textAlign: "right", fontSize: 11, marginBottom: 2 },
  chart: { paddingHorizontal: 12, paddingVertical: 5, marginBottom: 10, borderWidth: .7,
    borderColor: "#cde3de", borderRadius: 6 },
  chartHeading: { flexDirection: "row-reverse", alignItems: "center", justifyContent: "space-between" },
  chartRow: { flexDirection: "row-reverse", alignItems: "center", gap: 12, height: 20 },
  chartLabel: { width: "28%", overflow: "hidden", textAlign: "right", maxLines: 1, textOverflow: "ellipsis" },
  track: { flex: 1, height: 9, backgroundColor: "#edf3f3", borderRadius: 3 },
  chartValue: { width: 110, textAlign: "right", fontWeight: 700, maxLines: 1 },
  section: { textAlign: "right", color: "#176e65", fontWeight: 700, fontSize: 13, marginBottom: 5 },
  row: { flexDirection: "row-reverse", borderBottomWidth: .5, borderBottomColor: "#d9e7e4" },
  tableHead: { backgroundColor: "#dbeee9", borderBottomColor: "#176e65", borderBottomWidth: 1 },
  cell: { paddingVertical: 5, paddingHorizontal: 4, textAlign: "right", fontSize: 8 },
  headCell: { fontWeight: 700, color: "#164b49" },
  note: { textAlign: "right", color: "#8c4e16", fontSize: 9, marginTop: 5 },
  footer: { position: "absolute", bottom: 14, left: 30, right: 30, textAlign: "center",
    borderTopWidth: .5, borderTopColor: "#d9e7e4", paddingTop: 5, color: "#526777", fontSize: 8 },
});

function PdfChart({ chart }: Pick<ReportExport, "chart">) {
  const valid = chart?.filter(point => Number.isFinite(point.value));
  if (!valid?.length) return null;

  // React PDF cannot ellipsize an unbroken word with hyphenation disabled.
  const points = valid.slice(0, 8).map(({ label, value }) => ({
    label: label.trim().slice(0, 128).replace(/\s+/g, " ")
      .replace(/(\S{19})\S{2,}/gu, "$1…") || "—",
    value: wholeReportNumber(value),
  }));
  // Normalize before adding the two ranges so even opposite extremes cannot overflow.
  const peak = Math.max(1, ...points.map(point => Math.abs(point.value)));
  const ratios = points.map(point => point.value / peak);
  const negative = -Math.min(0, ...ratios);
  const span = negative + Math.max(0, ...ratios) || 1;
  const zero = negative / span * 100;

  const percent = (n: number) => `${n.toFixed(5)}%` as const;
  return <View wrap={false} style={styles.chart}>
    <View style={styles.chartHeading}>
      <Text style={styles.section}>مقارنة القيم</Text>
      {valid.length > points.length && <Text style={styles.metadata}>
        أول {number.format(points.length)} من {number.format(valid.length)}
      </Text>}
    </View>
    {points.map(({ label, value }, index) => {
      const color = value < 0 ? "#b54832" : value > 0 ? "#176e65" : "#526777";
      const width = Math.abs(ratios[index]) / span * 100;
      const amount = Math.abs(value) >= 1e18 ? value.toExponential(3) : number.format(value);
      return <View key={index} style={styles.chartRow}>
        <Text style={styles.chartLabel}>{label}</Text>
        <View style={styles.track}>
          {width > 0 && <View style={{ position: "absolute", height: 9, borderRadius: 2,
            backgroundColor: color, left: percent(value < 0 ? zero - width : zero), width: percent(width) }} />}
          <View style={{ position: "absolute", top: -2, height: 13, width: 1,
            backgroundColor: "#70918e", left: percent(zero) }} />
        </View>
        <Text style={[styles.chartValue, { color }]}>{amount}</Text>
      </View>;
    })}
  </View>;
}

function PdfReport({ report }: { report: ReportExport }) {
  const daily = report.key === "daily_customer_activity";
  const visibleRows = report.key === "customer_group_sales" ? report.rows.slice(0, 30) :
    report.key.startsWith("customer_group_") ? report.rows : report.rows.slice(0, 200);
  const wide = report.columns.length >= 10;
  const widths = report.columns.map((_, index) => {
    if (daily) return [20, 12, 8, 21, 21, 18][index];
    if (wide && report.key === "center_reps") return [3, 12, 7, 5][index] ?? 73 / (report.columns.length - 4);
    if (wide && report.key === "customer_group_sales") return index === 0 ? 24 :
      index === report.columns.length - 1 ? 10 : 66 / (report.columns.length - 2);
    if (wide && report.key === "customer_group_profit") return index === 0 ? 20 :
      index >= report.columns.length - 3 ? (index === report.columns.length - 1 ? 4 : 8) :
        60 / (report.columns.length - 4);
    return index === 0 && report.columns.length > 1 ? 28 :
      (report.columns.length > 1 ? 72 / (report.columns.length - 1) : 100);
  });
  return <Document title={`${report.title} — قرارة`} author="قرارة HR" language="ar">
    <Page size={wide ? "A3" : "A4"} orientation={daily ? "portrait" : "landscape"} style={styles.page} wrap>
      <View style={styles.header}><Image src={logo} style={styles.logo} />
        <View style={{ flex: 1 }}><Text style={styles.brand}>قرارة · التقارير الإدارية</Text>
          <Text style={styles.title}>{report.title}</Text></View></View>
      {daily ? <Text style={styles.metadata}>{report.branch} · {arabicDates(report.period)} · {report.source}</Text> : <>
        <Text style={styles.metadata}>الفرع: {report.branch} · الفترة: {arabicDates(report.period)}</Text>
        <Text style={styles.metadata}>المصدر: {report.source} · آخر تحديث/إعداد: {arabicTime(report.updatedAt)}</Text>
      </>}
      <View style={styles.summary}>{report.summary.map((line, index) => {
        if (!daily) return <Text key={index} style={styles.summaryLine}>{line}</Text>;
        const metric = /^(البيع قبل المرتجعات|التحصيل|.* يوم) · ([0-9].*)$/.exec(line);
        if (metric) return <View key={index} wrap={false} style={[styles.row, { paddingVertical: 2 }]}>
          <Text style={{ width: "54%", textAlign: "right", fontSize: 15, fontWeight: 700 }}>{metric[1]}</Text>
          <Text style={{ width: "46%", fontSize: 15, fontWeight: 700, color: "#126857" }}>{metric[2]}</Text>
        </View>;
        return <Text key={index} style={[styles.summaryLine, {
          fontSize: 13, lineHeight: 1.45, fontWeight: line.startsWith("أرصدة") ? 700 : 400,
          color: line.startsWith("غير متاح") ? "#9d371e" : "#123d48",
        }]}>{line}</Text>;
      })}</View>
      <PdfChart chart={report.chart} />
      <Text minPresenceAhead={report.chart?.length ? 45 : 0} style={styles.section}>{daily ? "حركة الفروع" : "التفاصيل"}</Text>
      <View style={[styles.row, styles.tableHead]} fixed>{report.columns.map((column, index) =>
        <Text key={index} style={[styles.cell, styles.headCell, { width: `${widths[index]}%`, fontSize: daily ? 10 : 8 }]}>{column}</Text>)}</View>
      {visibleRows.map((row, rowIndex) => <View key={rowIndex} style={styles.row} wrap={false}>
        {report.columns.map((_, index) => <Text key={index} style={[styles.cell, { width: `${widths[index]}%`, fontSize: daily ? 10 : 8 }]}>
          {String(display(row[index] ?? null))}</Text>)}</View>)}
      {!visibleRows.length && <Text style={styles.note}>لا توجد صفوف تفصيلية لهذا التقرير.</Text>}
      {report.rows.length > visibleRows.length && <Text style={styles.note}>
        يُعرض أول {visibleRows.length} صف في PDF؛ جميع الصفوف ({report.rows.length}) داخل ملف Excel المرفق.</Text>}
      {!daily && <Text style={styles.note}>الأرقام معروضة بدون كسور بحذف الجزء العشري؛ المراجعة الدقيقة من القيم الأصلية في النظام.</Text>}
      {report.notes?.map((note, index) => <Text key={index} style={styles.note}>{note}</Text>)}
      {report.audit && <View style={{ marginTop: 14 }}>
        <Text style={styles.section}>كشف مراجعة الأرقام</Text>
        <Text style={styles.metadata}>المصدر: {report.audit.sourceReport}</Text>
        <Text style={styles.metadata}>طريقة الحساب: {report.audit.method}</Text>
        {report.audit.checks.map((check, index) => <Text key={index} style={styles.note}>
          {check.period} · المصدر: {check.sourceTotal === null ? "غير قابل للجمع" : number.format(check.sourceTotal)} ·
          مجموع التفاصيل: {number.format(check.calculatedTotal)} · الفرق: {check.difference === null ? "غير قابل للمقارنة" : typeof formatAuditDifference(check.difference) === "string" ?
            String(formatAuditDifference(check.difference)) : number.format(check.difference)} · {check.currency}
        </Text>)}
        {report.audit.notes.map((note, index) => <Text key={index} style={styles.note}>{note}</Text>)}
      </View>}
      <Text fixed style={styles.footer} render={({ pageNumber, totalPages }) =>
        `قرارة HR · صفحة ${pageNumber} من ${totalPages} · التقرير مخصص للمستخدم المصرح له`} />
    </Page>
    {report.sections?.map((section, sectionIndex) => {
      const sectionRows = (section.pdfRows || section.rows).slice(0, report.key === "customer_group_sales" ? 30 : 200);
      const names = daily && section.title.startsWith("عملاء بفواتير تجاوزت");
      const widths = names ? [33, 16, 11, 14, 26] : section.columns.length === 8 ? [20, 20, 14, 12, 10, 10, 10, 4] :
        section.columns.map((_, index) => index === 0 ? 25 : 75 / (section.columns.length - 1));
      return <Page key={sectionIndex} size={names ? "A4" : "A3"} orientation={names ? "portrait" : "landscape"} style={styles.page} wrap>
        <View style={styles.header} fixed={names}><Image src={logo} style={styles.logo} />
          <View style={{ flex: 1 }}><Text style={styles.brand}>قرارة · التقارير الإدارية</Text>
            <Text style={styles.title}>{section.title}</Text></View></View>
        <Text fixed={names} style={styles.metadata}>{report.branch} · {arabicDates(report.period)} · {report.source}</Text>
        <View style={[styles.row, styles.tableHead]} fixed>{section.columns.map((column, index) =>
          <Text key={index} style={[styles.cell, styles.headCell, { width: `${widths[index]}%`, fontSize: names ? 13 : 8 }]}>{column}</Text>)}</View>
        {sectionRows.map((row, rowIndex) => <View key={rowIndex} style={names && rowIndex % 2 ? [styles.row, { backgroundColor: "#edf6f4" }] : styles.row} wrap={false}>
          {section.columns.map((_, index) => <Text key={index} style={[styles.cell, { width: `${widths[index]}%`, fontSize: names ? 13 : 8 }]}>
            {String(display(row[index] ?? null))}</Text>)}</View>)}
        {section.pdfNote && <Text style={styles.note}>{section.pdfNote}</Text>}
        {section.rows.length > sectionRows.length && !section.pdfNote && <Text style={styles.note}>
          يُعرض أول {sectionRows.length} صف في PDF؛ جميع الصفوف ({section.rows.length}) داخل ملف Excel.</Text>}
        <Text fixed style={styles.footer} render={({ pageNumber, totalPages }) =>
          `قرارة HR · صفحة ${pageNumber} من ${totalPages} · التقرير مخصص للمستخدم المصرح له`} />
      </Page>;
    })}
  </Document>;
}

function excelReport(report: ReportExport) {
  const excelValue = (value: ReportExport["rows"][number][number]) =>
    typeof value === "number" && !report.excelDecimalAmounts ? wholeReportNumber(value) : value ?? "";
  const numberFormat = report.excelDecimalAmounts ? "#,##0.###;[Red](#,##0.###)" : "#,##0;[Red](#,##0)";
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Qararah HR";
  workbook.created = new Date();
  const sheet = workbook.addWorksheet("التقرير", { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
  const width = Math.max(2, report.columns.length);
  sheet.mergeCells(1, 1, 1, width);
  sheet.getCell(1, 1).value = report.title;
  sheet.getCell(1, 1).font = { name: "Arial", size: 17, bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getCell(1, 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF176E65" } };
  sheet.getCell(1, 1).alignment = { horizontal: "right", vertical: "middle" };
  sheet.getRow(1).height = 30;
  const metadata = [`الفرع: ${report.branch}`, `الفترة: ${report.period}`,
    `المصدر: ${report.source}`, `آخر تحديث/إعداد: ${report.updatedAt}`];
  for (const line of metadata) {
    const row = sheet.addRow([line]);
    sheet.mergeCells(row.number, 1, row.number, width);
    row.getCell(1).alignment = { horizontal: "right" };
    row.getCell(1).font = { name: "Arial", size: 11, color: { argb: "FF526777" } };
  }
  sheet.addRow([]);
  for (const line of report.summary) {
    const row = sheet.addRow([line]);
    sheet.mergeCells(row.number, 1, row.number, width);
    row.getCell(1).alignment = { horizontal: "right" };
    row.getCell(1).font = { name: "Arial", size: 11, bold: true, color: { argb: "FF173F4C" } };
  }
  sheet.addRow([]);
  const header = sheet.addRow(report.columns);
  header.height = 25;
  header.eachCell(cell => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEFEA" } };
    cell.font = { name: "Arial", size: 11, bold: true, color: { argb: "FF164B49" } };
    cell.alignment = { horizontal: "right", vertical: "middle" };
  });
  for (const values of report.rows) {
    const row = sheet.addRow(values.map(excelValue));
    row.eachCell(cell => {
      cell.alignment = { horizontal: "right", vertical: "middle", wrapText: true };
      cell.font = { name: "Arial", size: 10 };
      if (typeof cell.value === "number") cell.numFmt = numberFormat;
    });
    if (row.number % 2 === 0) row.eachCell(cell => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF6FAF9" } };
    });
  }
  if (report.columns.length) sheet.autoFilter = { from: { row: header.number, column: 1 },
    to: { row: header.number + Math.max(report.rows.length, 1), column: report.columns.length } };
  sheet.views = [{ state: "frozen", ySplit: header.number, rightToLeft: true }];
  report.columns.forEach((column, index) => { sheet.getColumn(index + 1).width =
    Math.max(17, Math.min(42, column.length + (index === 0 ? 14 : 8))); });
  const precisionNote = report.excelDecimalAmounts ? [] :
    ["الأرقام بدون كسور بحذف الجزء العشري؛ المراجعة الدقيقة من القيم الأصلية في النظام."];
  for (const note of [...precisionNote, ...(report.notes || [])]) {
    const row = sheet.addRow([note]);
    sheet.mergeCells(row.number, 1, row.number, width);
    row.getCell(1).font = { name: "Arial", italic: true, color: { argb: "FF8C4E16" } };
  }
  for (const section of report.sections || []) {
    const extra = workbook.addWorksheet(section.title.slice(0, 31),
      { views: [{ state: "frozen", ySplit: 1, rightToLeft: true }] });
    const extraHeader = extra.addRow(section.columns);
    extraHeader.eachCell(cell => { cell.font = { name: "Arial", bold: true, color: { argb: "FF164B49" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEFEA" } }; });
    for (const values of section.rows) {
      const row = extra.addRow(values.map(excelValue));
      row.eachCell(cell => { cell.alignment = { horizontal: "right", vertical: "middle", wrapText: true };
        if (typeof cell.value === "number") cell.numFmt = numberFormat; });
    }
    extra.columns.forEach((column, index) => { column.width = index < 3 ? 28 : 18; });
    if (section.rows.length) extra.autoFilter = { from: { row: 1, column: 1 },
      to: { row: section.rows.length + 1, column: section.columns.length } };
  }
  if (report.audit) {
    const audit = workbook.addWorksheet("مراجعة الأرقام", { views: [{ rightToLeft: true }] });
    audit.addRow(["مصدر التقرير", report.audit.sourceReport]);
    audit.addRow(["طريقة الحساب", report.audit.method]);
    audit.addRow([]);
    const auditHeader = audit.addRow(["الفترة", "إجمالي المصدر", "مجموع التفاصيل", "الفرق", "العملة"]);
    auditHeader.eachCell(cell => { cell.font = { bold: true, color: { argb: "FF164B49" } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEFEA" } }; });
    for (const check of report.audit.checks) {
      const row = audit.addRow([check.period, check.sourceTotal === null ? null : wholeReportNumber(check.sourceTotal),
        wholeReportNumber(check.calculatedTotal), check.difference === null ? null : formatAuditDifference(check.difference), check.currency]);
      for (const index of [2, 3, 4]) row.getCell(index).numFmt = "#,##0;[Red](#,##0)";
    }
    audit.addRow([]);
    for (const note of report.audit.notes) audit.addRow([note]);
    audit.getColumn(1).width = 28;
    audit.getColumn(2).width = 24;
    audit.getColumn(3).width = 24;
    audit.getColumn(4).width = 24;
    audit.getColumn(5).width = 28;
  }
  return workbook;
}

function validateReportFile(report: ReportExport) {
  if (!report.columns.length || report.rows.some(row => row.length !== report.columns.length))
    throw new Error("بنية التقرير لا تسمح بإنشاء الملفات.");
  if (report.sections?.some(section => !section.columns.length ||
      section.rows.some(row => row.length !== section.columns.length) ||
      section.pdfRows?.some(row => row.length !== section.columns.length)))
    throw new Error("بنية تفاصيل التقرير غير صالحة.");
}

export async function createPdfReportFile(report: ReportExport) {
  validateReportFile(report);
  if (report.key === "actual_debt" && report.rows.length > 100) throw Error("تجاوز حد 100 زبون.");
  const pdf = report.key === "actual_debt"
    ? await (await import("./whatsapp-customer-pdf.mjs")).customerPdf(report, (await import("./command-details")).debtWidths)
    : report.key === "top_100_customer_debts"
    ? await (await import("./whatsapp-top-debt-image")).expandedDebtPdf(report)
    : report.key === "top_customer_debts"
    ? await renderToBuffer(<Document title={report.title}>
        {(await (await import("./whatsapp-top-debt-image")).debtPages(report)).map((page, i) =>
          <Page key={i} size="A4" wrap={false}><Image src={page} style={{ width: "100%" }} /></Page>)}
      </Document>)
    : report.key === "daily_customer_activity"
    ? await (await import("./whatsapp-customer-pdf.mjs")).customerPdf(report)
    : await renderToBuffer(<PdfReport report={report} />);
  if (pdf.length > 100_000_000) throw Error("حجم PDF يتجاوز 100 ميغابايت.");
  if (!pdf.length) throw new Error("تعذر إنشاء PDF.");
  return { fileName: `${reportFileBase(report)}.pdf`, mimeType: "application/pdf", bytes: pdf };
}

export async function createExcelReportFile(report: ReportExport) {
  validateReportFile(report);
  const workbook = excelReport(report);
  const excel = Buffer.from(await workbook.xlsx.writeBuffer());
  if (!excel.length) throw new Error("تعذر إنشاء Excel.");
  return { fileName: `${reportFileBase(report)}.xlsx`,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes: excel };
}

export async function createReportFiles(report: ReportExport) {
  const excel = await createExcelReportFile(report);
  const pdf = await createPdfReportFile(report);
  return { pdf, excel };
}
