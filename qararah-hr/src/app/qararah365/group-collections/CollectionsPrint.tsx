import type { CollectionSummary } from "@/lib/collection-summary";
import type { CustomerGroupCollectionsReport } from "@/lib/erpnext-group-collections";
import { summarizeGroupReconciliation } from "@/lib/customer-group-reconciliation";
import { reportNumber, reportTime, reportSourceLabel, type CacheInfo } from "../ReportPresentation";

const amount = (value: number | null) => <bdi dir="ltr">{value === null ? "غير متاح" : reportNumber(value)}</bdi>;
const title = "مديونية وتحصيل مجموعات العملاء";

export function CurrencyTotals({ totals, byCustomer }: { byCustomer: boolean; totals: CollectionSummary }) {
  const { currencies, count, minimum, searched } = totals;
  return <>
    {byCustomer && <div className="gc-scope">
      <strong>{minimum === null ? "جميع الزبائن" : "تقرير الإدارة"}</strong>
      {minimum !== null && <> · الحد الأدنى {amount(minimum)} بعملة الحساب</>}
      {searched && " · نتائج البحث فقط"} · عدد الزبائن {count}
    </div>}
    {Array.from(currencies, ([currency, total]) => <dl className="gc-totals" key={currency}>
    <div><dt>{byCustomer ? "المشتريات" : "المبيعات"} · {currency}</dt><dd>{amount(total.sales)}</dd></div>
    <div><dt>المقبوض · {currency}</dt><dd>{amount(total.received)}</dd></div>
    <div><dt>دين النهاية · {currency}</dt><dd>{amount(total.debt)}</dd></div>
    {minimum === null ? <div><dt>صافي النهاية · {currency}</dt><dd>{amount(total.net)}</dd></div> :
      <div><dt>ديون دون الحد · {currency}</dt><dd>{amount(total.excluded)}</dd></div>}
  </dl>)}
  </>;
}

export default function CollectionsPrint({ report, totals, byCustomer, full }: {
  totals: CollectionSummary; byCustomer: boolean; full: boolean;
  report: CustomerGroupCollectionsReport & { _cache?: CacheInfo };
}) {
  const period = <>{report.branch} · {report.year} · حتى <bdi>{report.asOf}</bdi></>;
  return <div className="gc-paper">
    <div className="gc-mast"><strong>قرارة 365</strong><span>{period}</span></div>
    <h1>{byCustomer ? "كشف مديونية الزبائن السنوي" : title}</h1>
    <p>{reportSourceLabel(report._cache)} · تاريخ الاستخراج {reportTime(report.fetchedAt)}</p>
    <CurrencyTotals byCustomer={byCustomer} totals={totals} />
    {!report.rows.length && <p>لا توجد مديونيات مطابقة.</p>}
    <table>
      <thead><tr><th>{byCustomer ? "الزبون ورقمه" : "المجموعة"}</th><th>العملة</th><th>دين البداية</th><th>{byCustomer ? "المشتريات" : "المبيعات"}</th><th>المقبوض</th>
        <th>دين النهاية</th><th>رصيد دائن</th><th>صافي النهاية</th></tr></thead>
      <tbody>{report.rows.map(row => <tr key={JSON.stringify([row.customerCode ?? row.group, row.currency])}>
        <th>{row.group}</th><td>{row.currency}</td><td>{amount(row.openingDebt)}
          {byCustomer && row.openingCredit > 0 && <div>دائن {amount(row.openingCredit)}</div>}</td>
        <td>{amount(row.totalInvoiced)}</td><td>{amount(row.totalCashReceived)}</td>
        <td>{amount(row.closingDebt)}</td><td>{amount(row.closingCredit)}</td>
        <td>{amount(row.closingDebt - row.closingCredit)}</td></tr>)}</tbody>
    </table>
    {byCustomer && <p>المشتريات من الفواتير والمقبوض من إيصالات القبض المعتمدة. يشمل رصيد النهاية أثر المرتجعات والتسويات.</p>}
    <p>دين النهاية هو مجموع الأرصدة المدينة. نطرح منه الأرصدة الدائنة لحساب الصافي، دون تسوية دين عميل برصيد عميل آخر.</p>
    {report.warnings.map((warning, i) => <p key={i}>تنبيه · {warning}</p>)}
    {full && report.rows.map(row => {
      const totals = summarizeGroupReconciliation(row.months);
      const lines = [...row.months.map(m => ({ ...m, label: m.month })),
        { ...row, ...totals, label: "الفترة" }];
      return <section className="gc-sheet" key={JSON.stringify([row.customerCode ?? row.group, row.currency])}>
        <div className="gc-mast"><strong>قرارة 365 · التحصيل الشهري</strong><span>{period}</span></div>
        <h2>{row.group} · {row.currency}</h2>
        <table>
          <thead><tr><th>الشهر</th><th>دين البداية</th><th>دائن البداية</th><th>{byCustomer ? "المشتريات" : "المبيعات"}</th>
            <th>المقبوض</th><th>دين النهاية</th><th>دائن النهاية</th></tr></thead>
          <tbody>{lines.map(m => <tr key={m.label}><th><bdi>{m.label}</bdi></th>
            <td>{amount(m.openingDebt)}</td><td>{amount(m.openingCredit)}</td><td>{amount(m.invoiced)}</td>
            <td>{amount(m.cashReceived)}</td><td>{amount(m.closingDebt)}</td><td>{amount(m.closingCredit)}</td></tr>)}</tbody>
        </table>
        <h3>مطابقة كشف المدينين</h3>
        <table>
          <thead><tr><th>الشهر</th><th>صافي البداية</th><th>السداد</th><th>المرتجعات</th>
            <th>غير مصنّف</th><th>فرق القبض</th><th>صافي النهاية</th></tr></thead>
          <tbody>{lines.map(m => <tr key={m.label}><th><bdi>{m.label}</bdi></th>
            <td>{amount(m.openingNet)}</td><td>{amount(m.ledgerPaid)}</td><td>{amount(m.returned)}</td>
            <td>{amount(m.otherChanges)}</td><td>{amount(m.cashReceived === null ? null : m.ledgerPaid - m.cashReceived)}</td>
            <td>{amount(m.closingNet)}</td></tr>)}</tbody>
        </table>
        <p>فرق القبض = السداد في كشف المدينين − إيصالات القبض. الفرق للمقارنة فقط ولا يُخصم مرة ثانية.</p>
        {Math.abs(totals.continuityDifference) > 0.01 && <p>فرق مطابقة الفترة {amount(totals.continuityDifference)} · راجع أرصدة الأشهر.</p>}
        {row.notes.map((note, i) => <p key={i}>{note}</p>)}
        {!byCustomer && row.months.flatMap(m => m.notes.map((note, i) => <p key={m.month + i}><bdi>{m.month}</bdi> · {note}</p>))}
      </section>;
    })}
  </div>;
}
