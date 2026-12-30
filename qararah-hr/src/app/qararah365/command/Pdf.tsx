import { debtWidths } from "@/lib/command-details";
import path from "node:path";
import { Document, Page, Text, View, Font, renderToBuffer } from "@react-pdf/renderer";
import type { Sheet } from "./export";
Font.register({ family: "Command", src: path.join(process.cwd(), "public", "fonts", "Amiri-Regular.ttf") });
Font.registerHyphenationCallback((word) => [word]);
export async function makePdf(title: string, dates: string, sheets: Sheet[]) {
  return renderToBuffer(
    <Document title={title}>
      <Page
        size="A4"
        orientation={sheets.some((s) => s.headers.length > 6) ? "landscape" : "portrait"}
        style={{
          fontFamily: "Command",
          fontSize: 11,
          textAlign: "right",
          color: "#162f4b",
          padding: 32,
          paddingBottom: 45,
        }}
      >
        <View fixed style={{ marginBottom: 10 }}>
          <Text style={{ fontSize: 16, color: "#086f65" }}>{title}</Text>
          <Text>{dates}</Text>
        </View>
        {sheets.map((t) => (
          <View key={t.name}>
            <Text minPresenceAhead={60} style={{ marginTop: 10, fontSize: 15 }}>
              {t.name}
            </Text>
            {[t.headers, ...t.rows].map((row, i) => (
              <View
                key={i}
                wrap={false}
                style={{
                  flexDirection: "row-reverse",
                  backgroundColor: i === 0 ? "#104457" : i % 2 ? "#edf6f5" : "white",
                  color: i === 0 ? "white" : "#162f4b",
                  padding: 4,
                }}
              >
                {row.map((v, j) => (
                  <Text
                    key={j}
                    style={{
                      width: (row.length === debtWidths.length ? debtWidths[j] : 100 / row.length) + "%",
                      ...(row.length === debtWidths.length
                        ? { fontSize: 9, paddingHorizontal: 1 }
                        : { paddingHorizontal: 3 }),
                    }}
                  >
                    {v === null
                      ? "—"
                      : typeof v === "number"
                        ? v.toLocaleString("en-US", { maximumFractionDigits: 3 })
                        : v}
                  </Text>
                ))}
              </View>
            ))}
          </View>
        ))}
        <Text
          fixed
          style={{ position: "absolute", bottom: 15, right: 32 }}
          render={({ pageNumber, totalPages }) => pageNumber + " / " + totalPages}
        />
      </Page>
    </Document>,
  );
}
