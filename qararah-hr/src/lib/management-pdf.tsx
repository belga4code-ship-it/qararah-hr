import "server-only";
/* eslint-disable jsx-a11y/alt-text -- React PDF Image does not accept an alt prop. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Document, Font, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { ManagementPdfPayload, ManagementPdfTable } from "./management-pdf-types";

const fontDirectory = path.join(process.cwd(), "public", "fonts");
const logo = { data: readFileSync(path.join(process.cwd(), "public", "qararah-mark.jpeg")), format: "jpg" as const };
Font.register({
  family: "Amiri",
  fonts: [
    { src: path.join(fontDirectory, "Amiri-Regular.ttf"), fontWeight: 400 },
    { src: path.join(fontDirectory, "Amiri-Bold.ttf"), fontWeight: 700 },
  ],
});
Font.registerHyphenationCallback(word => [word]);

const colors = { ink: "#173f4c", green: "#176e65", muted: "#526777", line: "#d9e7e4",
  pale: "#edf6f4", amber: "#8c4e16", amberPale: "#fff2e6", red: "#973f34" };
const styles = StyleSheet.create({
  page: { paddingTop: 34, paddingHorizontal: 34, paddingBottom: 42, fontFamily: "Amiri", fontSize: 11, color: colors.ink },
  header: { flexDirection: "row-reverse", alignItems: "center", gap: 11, borderBottomWidth: 2,
    borderBottomColor: colors.green, paddingBottom: 11, marginBottom: 16 },
  logo: { width: 42, height: 42 },
  headerText: { flex: 1, textAlign: "right" },
  brand: { fontSize: 10, color: colors.green, textAlign: "right" },
  title: { fontSize: 21, fontWeight: 700, color: colors.ink, textAlign: "right" },
  subtitle: { color: colors.muted, textAlign: "right", marginBottom: 3 },
  badge: { alignSelf: "flex-end", paddingHorizontal: 9, paddingVertical: 5, borderRadius: 5,
    backgroundColor: colors.pale, color: colors.green, textAlign: "right", marginBottom: 13 },
  badgeWarning: { backgroundColor: colors.amberPale, color: colors.amber },
  sectionTitle: { fontSize: 15, fontWeight: 700, color: colors.green, textAlign: "right",
    marginTop: 14, marginBottom: 8 },
  kpis: { flexDirection: "row-reverse", flexWrap: "wrap", gap: 7, marginBottom: 5 },
  kpi: { width: "31.6%", minHeight: 66, padding: 9, borderWidth: 1, borderColor: colors.line, borderRadius: 6 },
  kpiLabel: { fontSize: 9, color: colors.muted, textAlign: "right" },
  kpiValue: { fontSize: 16, fontWeight: 700, color: colors.ink, textAlign: "right" },
  kpiUnit: { fontSize: 8, color: colors.muted, textAlign: "right" },
  statusRow: { flexDirection: "row-reverse", alignItems: "flex-start", gap: 6, borderBottomWidth: 1,
    borderBottomColor: colors.line, paddingVertical: 5 },
  statusName: { width: "24%", fontWeight: 700, textAlign: "right" },
  statusInfo: { flex: 1, textAlign: "right", color: colors.muted },
  statusFailed: { color: colors.red },
  point: { textAlign: "right", marginBottom: 5, lineHeight: 1.45 },
  tableChunk: { marginTop: 7, marginBottom: 6 },
  tableHeader: { flexDirection: "row-reverse", backgroundColor: colors.pale, borderBottomWidth: 1,
    borderBottomColor: colors.green },
  tableRow: { flexDirection: "row-reverse", borderBottomWidth: 0.5, borderBottomColor: colors.line },
  tableCell: { flex: 1, paddingVertical: 5, paddingHorizontal: 6, textAlign: "right", fontSize: 8.5 },
  tableCellHeader: { fontWeight: 700, color: colors.green },
  footer: { position: "absolute", bottom: 14, left: 34, right: 34, borderTopWidth: 0.5,
    borderTopColor: colors.line, paddingTop: 5, color: colors.muted, fontSize: 8, textAlign: "center" },
});

function formatTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "غير متاح";
  return new Intl.DateTimeFormat("ar-LY", { timeZone: "Africa/Tripoli", dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function TableSection({ table }: { table: ManagementPdfTable }) {
  const chunks: string[][][] = [];
  for (let i = 0; i < table.rows.length; i += 12) chunks.push(table.rows.slice(i, i + 12));
  const renderChunk = (chunk: string[][], chunkIndex: number) => <View key={`${table.title}-${chunkIndex}`} style={styles.tableChunk} wrap={false}>
    <View style={styles.tableHeader}>{table.headers.map((header, i) =>
      <Text key={`${header}-${i}`} style={[styles.tableCell, styles.tableCellHeader]}>{header}</Text>)}</View>
    {chunk.map((row, rowIndex) => <View key={`${chunkIndex}-${rowIndex}`} style={styles.tableRow}>
      {row.map((cell, i) => <Text key={i} style={styles.tableCell}>{cell || "—"}</Text>)}
    </View>)}
  </View>;
  return <View>
    {chunks.length ? <>
      <View wrap={false}><Text style={styles.sectionTitle}>{table.title} · {table.rows.length} صف</Text>
        {renderChunk(chunks[0], 0)}</View>
      {chunks.slice(1).map((chunk, index) => renderChunk(chunk, index + 1))}
    </> : <><Text style={styles.sectionTitle}>{table.title} · 0 صف</Text>
      <Text style={styles.point}>لا توجد صفوف في هذا القسم.</Text></>}
  </View>;
}

function ManagementDocument({ data }: { data: ManagementPdfPayload }) {
  const ready = data.sections.filter(section => section.status === "ready").length;
  const stale = data.sections.filter(section => section.source === "stale").length;
  const drive = data.sections.filter(section => section.source === "drive").length;
  const complete = ready === data.sections.length && data.sections.length === 7 && stale === 0 && drive === 0 &&
    data.reconciliation.status === "match";
  return <Document title={`تقرير المدير - ${data.branch}`} author="قرارة 365" language="ar">
    <Page size="A4" style={styles.page} wrap>
      <View style={styles.header}>
        <Image src={logo} style={styles.logo} />
        <View style={styles.headerText}><Text style={styles.brand}>قرارة 365 · ذكاء الأعمال</Text>
          <Text style={styles.title}>{data.mode === "summary" ? "ملخص تقرير المدير" : "تقرير المدير التفصيلي"}</Text></View>
      </View>
      <Text style={styles.subtitle}>الفرع: {data.branch} · الفترة: {data.from} إلى {data.to}</Text>
      <Text style={styles.subtitle}>تاريخ إعداد الملف: {formatTime(data.generatedAt)}</Text>
      <Text style={complete ? styles.badge : [styles.badge, styles.badgeWarning]}>
        {complete ? "التقرير مكتمل ومطابق · 7 من 7 أقسام" : ready === 7 ?
          `7 من 7 أقسام متاحة · ${stale} مؤقتة قديمة · ${drive} من Google Drive` : `تقرير جزئي · ${ready} من 7 أقسام متاحة`}
      </Text>
      <Text style={data.reconciliation.status === "match" ? styles.subtitle : styles.statusFailed}>
        {data.reconciliation.status === "match" ? "مطابقة ERPNext: ناجحة" :
          data.reconciliation.status === "difference" ? "مطابقة ERPNext: توجد فروقات، لا تعتمد التقرير" :
            "مطابقة ERPNext: غير متاحة، لا تعتمد التقرير"}
      </Text>
      <Text style={styles.sectionTitle}>حالة المصادر</Text>
      {data.sections.map(section => {
        const source = section.status === "failed" ? "تعذر الجلب" : section.status === "waiting" ? "لم يكتمل الجلب" :
          section.source === "drive" ? "نسخة Google Drive" : section.source === "stale" ? "نسخة مؤقتة قديمة" :
            section.source === "cache" ? "نسخة مؤقتة حديثة" : "ERPNext مباشر";
        return <View key={section.key} style={styles.statusRow} wrap={false}>
          <Text style={styles.statusName}>{section.label}</Text>
          <Text style={section.status === "failed" ? [styles.statusInfo, styles.statusFailed] : styles.statusInfo}>
            {source}{section.updatedAt ? ` · ${formatTime(section.updatedAt)}` : ""}
            {section.coverage ? ` · ${section.coverage.from} إلى ${section.coverage.to}` : ""}
            {section.error ? ` · ${section.error}` : ""}
          </Text>
        </View>;
      })}
      {data.kpis.length > 0 && <><Text style={styles.sectionTitle}>الأرقام الرئيسية</Text>
        <View style={styles.kpis}>{data.kpis.map((kpi, i) => <View key={`${kpi.label}-${i}`} style={styles.kpi} wrap={false}>
          <Text style={styles.kpiLabel}>{kpi.label}</Text><Text style={styles.kpiValue}>{kpi.value}</Text>
          <Text style={styles.kpiUnit}>{kpi.unit}</Text></View>)}</View></>}
      <Text style={styles.sectionTitle}>الملخص التنفيذي</Text>
      {(data.mode === "summary" ? data.points.slice(0, 10) : data.points).map((point, i) =>
        <Text key={i} style={styles.point}>• {point}</Text>)}
      {data.mode === "summary" && data.points.length > 10 &&
        <Text style={styles.point}>توجد مؤشرات إضافية في التقرير التفصيلي.</Text>}
      {data.mode === "full" && data.tables.map(table => <TableSection key={table.title} table={table} />)}
      <Text fixed style={styles.footer} render={({ pageNumber, totalPages }) =>
        `قرارة 365 · ${data.branch} · صفحة ${pageNumber} من ${totalPages}`} />
    </Page>
  </Document>;
}

export async function renderManagementPdf(data: ManagementPdfPayload) {
  return renderToBuffer(<ManagementDocument data={data} />);
}
