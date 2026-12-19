import "server-only";
/* eslint-disable jsx-a11y/alt-text -- React PDF Image does not accept an alt prop. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Document, Font, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { InventoryAnalysis, InventoryStatus } from "./inventory-analysis";

const fontDirectory = path.join(process.cwd(), "public", "fonts");
Font.register({ family: "Amiri", fonts: [
  { src: path.join(fontDirectory, "Amiri-Regular.ttf"), fontWeight: 400 },
  { src: path.join(fontDirectory, "Amiri-Bold.ttf"), fontWeight: 700 },
] });
Font.registerHyphenationCallback(word => [word]);
const logo = { data: readFileSync(path.join(process.cwd(), "public", "qararah-mark.jpeg")), format: "jpg" as const };
const format = new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 2 });
const names: Record<InventoryStatus, string> = { severe: "ركود شديد", stagnant: "راكد", no_sale: "دون بيع بالفترة",
  slow: "بطيء", recent: "حديث التوفر", active: "نشط", unconfirmed: "غير مؤكد", none: "دون رصيد" };
const styles = StyleSheet.create({
  page: { padding: 28, paddingBottom: 38, fontFamily: "Amiri", fontSize: 9, color: "#173f4c" },
  header: { flexDirection: "row-reverse", alignItems: "center", gap: 10, borderBottomWidth: 2,
    borderBottomColor: "#176e65", paddingBottom: 8, marginBottom: 9 },
  logo: { width: 40, height: 40 },
  brand: { fontSize: 8, color: "#176e65", textAlign: "right" },
  title: { fontSize: 19, fontWeight: 700, textAlign: "right" },
  right: { textAlign: "right", marginBottom: 3 },
  note: { textAlign: "right", color: "#8c4e16", marginBottom: 5 },
  cards: { flexDirection: "row-reverse", flexWrap: "wrap", gap: 6, marginVertical: 9 },
  card: { width: "19%", borderWidth: 1, borderColor: "#d9e7e4", padding: 6, borderRadius: 5 },
  cardLabel: { textAlign: "right", fontSize: 8, color: "#526777" },
  cardValue: { textAlign: "right", fontSize: 12, fontWeight: 700 },
  tableHeader: { flexDirection: "row-reverse", backgroundColor: "#edf6f4", borderBottomWidth: 1,
    borderBottomColor: "#176e65" },
  tableRow: { flexDirection: "row-reverse", borderBottomWidth: .5, borderBottomColor: "#d9e7e4" },
  cell: { paddingVertical: 4, paddingHorizontal: 3, textAlign: "right", fontSize: 7 },
  cellCode: { width: "21%" }, cellBranch: { width: "8%" }, cellQty: { width: "8%" },
  cellValue: { width: "9%" }, cellAge: { width: "9%" }, cellCost: { width: "15%" },
  cellSelling: { width: "9%" }, cellStatus: { width: "9%" }, cellAction: { width: "12%" },
  section: { fontSize: 13, color: "#176e65", fontWeight: 700, textAlign: "right", marginTop: 9, marginBottom: 5 },
  footer: { position: "absolute", bottom: 12, left: 28, right: 28, textAlign: "center",
    borderTopWidth: .5, borderTopColor: "#d9e7e4", color: "#526777", paddingTop: 4, fontSize: 7 },
});

function InventoryDocument({ report, approvedAt }: { report: InventoryAnalysis; approvedAt: string | null }) {
  const cards = [
    ["الرصيد الرسمي", report.summary.officialValue], ["المؤهل للتحليل", report.summary.totalValue],
    ["دون خروج بالفترة", report.summary.noOutValue], ["دون بيع بالفترة", report.summary.noSaleValue],
    ["الراكد المؤكد", report.summary.stagnantValue], ["بطيء الحركة", report.summary.slowValue],
    ["المستهدف", report.summary.targetValue], ["فرق الإحلال التقديري", report.summary.replacementDifferenceValue ?? 0],
  ] as const;
  return <Document title="تحليل المخزون والتوصيات — قرارة" author="قرارة 365" language="ar">
    <Page size="A4" orientation="landscape" style={styles.page} wrap>
      <View style={styles.header}><Image src={logo} style={styles.logo} />
        <View style={{ flex: 1 }}><Text style={styles.brand}>قرارة 365 · لوحة الإدارة</Text>
          <Text style={styles.title}>تحليل المخزون والتوصيات</Text></View></View>
      <Text style={styles.right}>الفترة: {report.options.from} إلى {report.options.to} · تاريخ الاستخراج: {report.generatedAt.slice(0, 16).replace("T", " ")}</Text>
      <Text style={styles.right}>الحالة: {approvedAt ? `معتمد في ${approvedAt.slice(0, 16).replace("T", " ")}` : "مسودة"} · الأصناف: {report.items.length}</Text>
      {report.sources.map(source => <Text key={source.branchId} style={styles.right}>
        {source.branch}: {source.source.kind === "live" ? "ERPNext مباشر" : source.source.kind === "drive" ? "Google Drive" : "Excel يدوي"}
        · تاريخ البيانات {source.source.asOf}{source.source.note ? ` · ${source.source.note}` : ""}</Text>)}
      {report.summary.partial && <Text style={styles.note}>تقرير جزئي أو توجد بيانات غير مؤكدة؛ لا يُستخدم لاعتماد قرار محاسبي.</Text>}
      <View style={styles.cards}>{cards.map(([label, value]) => <View key={label} style={styles.card}>
        <Text style={styles.cardLabel}>{label}</Text><Text style={styles.cardValue}>{format.format(value)} د.ل</Text></View>)}</View>
      <Text style={styles.right}>نسبة المخزون المستهدف: {report.summary.targetPercent === null ? "غير متاحة" : `${format.format(report.summary.targetPercent)}%`}</Text>
      <Text style={styles.note}>تكلفة الإحلال وحد تغطية التكلفة تقديرات إدارية مستقلة عن القيمة الدفترية، وقبل المصاريف والضرائب وهامش الربح.</Text>
      <Text style={styles.note}>أسعار الدولار الشهرية مثبتة لـ {report.summary.fxMonthlyCount ?? 0} صنف؛ تقدير يحتاج مراجعة لـ {report.summary.fxEstimatedCount ?? 0} صنف. فرق التكلفة مقارنة بتقييم الرصيد، وليس ربحاً محاسبياً.</Text>
      <Text style={styles.section}>الأصناف مرتبة حسب الأولوية</Text>
      <View style={styles.tableHeader} fixed>
        <Text style={[styles.cell, styles.cellCode]}>الصنف / آخر بيع وخروج</Text><Text style={[styles.cell, styles.cellBranch]}>الفرع</Text>
        <Text style={[styles.cell, styles.cellQty]}>الرصيد</Text><Text style={[styles.cell, styles.cellValue]}>القيمة د.ل</Text>
        <Text style={[styles.cell, styles.cellAge]}>دون بيع</Text><Text style={[styles.cell, styles.cellCost]}>التقييم / الإحلال / الحد</Text>
        <Text style={[styles.cell, styles.cellSelling]}>البيع / الفرق</Text>
        <Text style={[styles.cell, styles.cellStatus]}>التصنيف</Text><Text style={[styles.cell, styles.cellAction]}>التوصية</Text>
      </View>
      {report.items.map(item => <View key={`${item.branchId}:${item.code}`} style={styles.tableRow} wrap={false}>
        <Text style={[styles.cell, styles.cellCode]}>{item.name} · {item.code}{"\n"}بيع: {item.lastSale || "غير متاح"} · خروج: {item.lastOut || "غير متاح"}</Text>
        <Text style={[styles.cell, styles.cellBranch]}>{item.branch}</Text>
        <Text style={[styles.cell, styles.cellQty]}>{format.format(item.qty)} {item.unit}</Text>
        <Text style={[styles.cell, styles.cellValue]}>{format.format(item.value)}</Text>
        <Text style={[styles.cell, styles.cellAge]}>خروج: {item.daysWithoutOut === null ? "؟" : `${item.daysWithoutOut} يوم+`}{"\n"}بيع: {item.daysWithoutSale === null ? "؟" : `${item.daysWithoutSale} يوم+`}</Text>
        <Text style={[styles.cell, styles.cellCost]}>{item.unitCost === null ? "—" : format.format(item.unitCost)} / {item.replacementCost === null ? "—" : format.format(item.replacementCost)} / {item.suggestedFloor === null ? "—" : format.format(item.suggestedFloor)}{"\n"}فرق: {item.costDifference == null ? "—" : format.format(item.costDifference)} · دولار {item.fxRateUsed == null ? "—" : format.format(item.fxRateUsed)} {item.purchaseMonth || ""}</Text>
        <Text style={[styles.cell, styles.cellSelling]}>{item.currentSellingPrice === null ? "—" : format.format(item.currentSellingPrice)} / {item.priceGap === null ? "—" : format.format(item.priceGap)}</Text>
        <Text style={[styles.cell, styles.cellStatus]}>{names[item.status]}</Text>
        <Text style={[styles.cell, styles.cellAction]}>{item.recommendation}</Text>
      </View>)}
      <Text fixed style={styles.footer} render={({ pageNumber, totalPages }) =>
        `قرارة 365 · صفحة ${pageNumber} من ${totalPages} · التقرير للقراءة والتوصية فقط`} />
    </Page>
  </Document>;
}

export async function renderInventoryAnalysisPdf(report: InventoryAnalysis, approvedAt: string | null) {
  return renderToBuffer(<InventoryDocument report={report} approvedAt={approvedAt} />);
}
