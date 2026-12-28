export type CollectionLedgerRow = Record<string, unknown>;
export type CollectionReceipt = {
  name: string; party: string; posting_date: string; paid_amount: number;
  paid_from_account_currency: string;
};
export type CollectionMonthInput = { month: string; to: string; rows: CollectionLedgerRow[] };
export type CollectionMonth = {
  month: string; to: string; openingDebt: number; closingDebt: number;
  openingCredit: number; closingCredit: number; openingNet: number; closingNet: number;
  invoiced: number; ledgerPaid: number; returned: number; otherChanges: number;
  cashReceived: number | null;
  nonCashAdjustments: number | null; receiptCount: number; notes: string[];
};
export type CollectionGroupRow = {
  customerCode?: string; group: string; currency: string; months: CollectionMonth[];
  openingDebt: number; closingDebt: number; openingCredit: number; closingCredit: number;
  totalInvoiced: number; totalCashReceived: number | null;
  totalNonCashAdjustments: number | null; notes: string[];
};
export type CollectionAnalysis = { rows: CollectionGroupRow[]; warnings: string[] };

function amount(row: CollectionLedgerRow, key: string) {
  const value = row[`${key}_in_account_currency`] ?? row[key];
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)))
    throw new Error(`حقل ${key} غير متاح في تقرير العملاء؛ لا يمكن اعتماد النتيجة.`);
  return Number(value);
}

type AccountBalance = { party: string; opening: number; invoiced: number; paid: number; closing: number };
const money = (value: number) => new Intl.NumberFormat("ar-LY", { maximumFractionDigits: 3 }).format(value);

function balanceNotes(period: Pick<CollectionMonth, "closingDebt" | "closingCredit" | "ledgerPaid" |
  "cashReceived" | "otherChanges" | "returned">,
  accounts: Map<string, AccountBalance>): string[] {
  const notes: string[] = [];
  const values = [...accounts.values()];
  const debtors = values.filter(item => item.closing > 0.01).sort((a, b) => b.closing - a.closing);
  const creditors = values.filter(item => item.closing < -0.01).sort((a, b) => a.closing - b.closing);
  if (period.closingDebt > 0.01) {
    const shown = debtors.slice(0, 3).map(item => `${item.party} ${money(item.closing)}`);
    notes.push(`الدين على: ${shown.join("، ")}${debtors.length > 3 ? `، و${debtors.length - 3} آخرين` : ""}.`);
  }
  if (period.closingCredit > 0.01) {
    const shown = creditors.slice(0, 2).map(item => `${item.party} ${money(-item.closing)}`);
    notes.push(`رصيد دائن منفصل ${money(period.closingCredit)}؛ منه ${shown.join("، ")}${creditors.length > 2 ? `، و${creditors.length - 2} آخرين` : ""}. لا يُخصم من دين عميل آخر.`);
  }
  if (period.closingDebt > 0.01 && period.closingCredit > 0.01) {
    const net = period.closingDebt - period.closingCredit;
    notes.push(`الصافي بعد المقارنة ${money(Math.abs(net))} ${net < 0 ? "دائن" : "دين"}؛ المعروض في عمود الدين هو مجموع ديون العملاء فقط.`);
  }
  if (period.cashReceived === null) notes.push("إيصالات القبض غير متاحة؛ لا يمكن مطابقتها مع كشف الذمم.");
  else {
    const paidDifference = period.ledgerPaid - period.cashReceived;
    if (Math.abs(paidDifference) > 0.01) notes.push(paidDifference > 0
      ? `سداد كشف الذمم أعلى من إيصالات القبض بـ${money(paidDifference)}؛ راجع الفروقات السعرية والقيود.`
      : `إيصالات القبض أعلى من السداد في كشف الذمم بـ${money(-paidDifference)}؛ قد تشمل دفعات مقدمة.`);
  }
  if (period.returned > 0.01) notes.push(`مرتجعات خفّضت الدين بـ${money(period.returned)}.`);
  if (Math.abs(period.otherChanges) > 0.01) notes.push(`حركات أخرى غير مصنفة ${period.otherChanges < 0 ? "خفّضت" : "زادت"} صافي الرصيد بـ${money(Math.abs(period.otherChanges))}؛ راجع المستندات لمعرفة نوعها.`);
  return notes.length ? notes : ["لا توجد أرصدة أو فروقات تحتاج شرحًا في هذه الفترة."];
}

export function analyzeCustomerGroupCollections(
  months: CollectionMonthInput[], receipts: CollectionReceipt[] | null,
  customerGroups: Map<string, string>,
): CollectionAnalysis {
  if (!months.length) throw new Error("لا توجد أشهر للتحليل.");
  const warnings: string[] = [];
  const output = new Map<string, CollectionGroupRow>();
  const balancesByGroupMonth = new Map<string, Map<string, AccountBalance>>();
  const monthAt = (group: string, currency: string, month: string) => {
    const key = `${group}\u0000${currency}`;
    if (!output.has(key)) output.set(key, { group, currency, months: months.map(item => ({
      month: item.month, to: item.to, openingDebt: 0, closingDebt: 0, openingCredit: 0,
      closingCredit: 0, openingNet: 0, closingNet: 0, invoiced: 0, ledgerPaid: 0,
      returned: 0, otherChanges: 0, cashReceived: receipts ? 0 : null,
      nonCashAdjustments: receipts ? 0 : null,
      receiptCount: 0, notes: [],
    })), openingDebt: 0, closingDebt: 0, openingCredit: 0, closingCredit: 0,
      totalInvoiced: 0, totalCashReceived: receipts ? 0 : null,
      totalNonCashAdjustments: receipts ? 0 : null, notes: [] });
    const groupRow = output.get(key)!;
    return { groupRow, monthRow: groupRow.months.find(item => item.month === month)! };
  };
  const ledgerByMonth = new Map<string, Map<string, { opening: number; closing: number }>>();
  let unknownGroups = 0;
  for (const period of months) {
    const accounts = new Map<string, { opening: number; closing: number }>();
    ledgerByMonth.set(period.month, accounts);
    for (const row of period.rows) {
      const party = String(row.party || "").trim();
      if (!party) continue;
      const group = customerGroups.get(party) || String(row.customer_group || "").trim() || "غير محدد";
      if (group === "غير محدد") unknownGroups++;
      const currency = String(row.account_currency || row.currency || "عملة غير محددة").trim();
      const opening = amount(row, "opening_balance");
      const closing = amount(row, "closing_balance");
      const invoiced = amount(row, "invoiced_amount");
      const paid = amount(row, "paid_amount");
      const returned = amount(row, "return_amount");
      const { monthRow } = monthAt(group, currency, period.month);
      monthRow.openingDebt += Math.max(0, opening);
      monthRow.closingDebt += Math.max(0, closing);
      monthRow.openingCredit += Math.max(0, -opening);
      monthRow.closingCredit += Math.max(0, -closing);
      monthRow.openingNet += opening;
      monthRow.closingNet += closing;
      monthRow.invoiced += invoiced;
      monthRow.ledgerPaid += paid;
      monthRow.returned += returned;
      monthRow.otherChanges += closing - (opening + invoiced - paid - returned);
      const balanceKey = `${group}\u0000${currency}\u0000${period.month}`;
      if (!balancesByGroupMonth.has(balanceKey)) balancesByGroupMonth.set(balanceKey, new Map());
      const byParty = balancesByGroupMonth.get(balanceKey)!;
      const balance = byParty.get(party) || { party, opening: 0, invoiced: 0, paid: 0, closing: 0 };
      balance.opening += opening; balance.invoiced += invoiced; balance.paid += paid; balance.closing += closing;
      byParty.set(party, balance);
      const accountKey = `${party}\u0000${currency}`;
      const account = accounts.get(accountKey) || { opening: 0, closing: 0 };
      account.opening += opening; account.closing += closing;
      accounts.set(accountKey, account);
    }
  }
  for (let index = 1; index < months.length; index++) {
    const previous = ledgerByMonth.get(months[index - 1].month)!;
    const current = ledgerByMonth.get(months[index].month)!;
    let differences = 0;
    for (const key of new Set([...previous.keys(), ...current.keys()])) {
      const closing = previous.get(key)?.closing ?? 0;
      const opening = current.get(key)?.opening ?? 0;
      if (Math.abs(closing - opening) > 0.01) differences++;
    }
    if (differences) warnings.push(`${months[index].month}: ${differences} حساب لا يطابق افتتاحه ختام الشهر السابق.`);
  }
  if (receipts) {
    const seen = new Set<string>();
    let missingCurrency = 0;
    let unknownReceiptGroups = 0;
    for (const receipt of receipts) {
      if (seen.has(receipt.name)) continue;
      seen.add(receipt.name);
      if (!Number.isFinite(receipt.paid_amount) || receipt.paid_amount <= 0) continue;
      const month = receipt.posting_date.slice(0, 7);
      if (!months.some(item => item.month === month)) continue;
      const group = customerGroups.get(receipt.party) || "غير محدد";
      if (group === "غير محدد") unknownReceiptGroups++;
      const currency = receipt.paid_from_account_currency.trim() || "عملة غير محددة";
      if (currency === "عملة غير محددة") missingCurrency++;
      const { monthRow } = monthAt(group, currency, month);
      monthRow.cashReceived = (monthRow.cashReceived ?? 0) + receipt.paid_amount;
      monthRow.receiptCount++;
    }
    if (missingCurrency) warnings.push(`${missingCurrency} إيصال قبض بلا عملة حساب مؤكدة.`);
    if (unknownReceiptGroups) warnings.push(`${unknownReceiptGroups} إيصال قبض دون مجموعة عميل مؤكدة.`);
  } else warnings.push("تعذر قراءة إيصالات القبض؛ التحصيل غير متاح، ولا يُعرض صفرًا.");
  if (unknownGroups) warnings.push(`${unknownGroups} صف حساب دون مجموعة عميل مؤكدة؛ راجع دليل العملاء.`);
  const rows = [...output.values()].map(groupRow => {
    for (const monthRow of groupRow.months) {
      monthRow.nonCashAdjustments = monthRow.cashReceived === null ? null :
        monthRow.ledgerPaid - monthRow.cashReceived - monthRow.otherChanges;
      monthRow.notes = balanceNotes(monthRow,
        balancesByGroupMonth.get(`${groupRow.group}\u0000${groupRow.currency}\u0000${monthRow.month}`) || new Map());
    }
    groupRow.openingDebt = groupRow.months[0].openingDebt;
    groupRow.openingCredit = groupRow.months[0].openingCredit;
    groupRow.closingDebt = groupRow.months.at(-1)!.closingDebt;
    groupRow.closingCredit = groupRow.months.at(-1)!.closingCredit;
    groupRow.totalInvoiced = groupRow.months.reduce((sum, month) => sum + month.invoiced, 0);
    groupRow.totalCashReceived = receipts ? groupRow.months.reduce((sum, month) => sum + (month.cashReceived ?? 0), 0) : null;
    groupRow.totalNonCashAdjustments = groupRow.months.some(month => month.nonCashAdjustments === null) ? null :
      groupRow.months.reduce((sum, month) => sum + (month.nonCashAdjustments ?? 0), 0);
    const last = groupRow.months.at(-1)!;
    groupRow.notes = balanceNotes({ closingDebt: groupRow.closingDebt, closingCredit: groupRow.closingCredit,
      ledgerPaid: groupRow.months.reduce((sum, month) => sum + month.ledgerPaid, 0),
      cashReceived: groupRow.totalCashReceived,
      otherChanges: groupRow.months.reduce((sum, month) => sum + month.otherChanges, 0),
      returned: groupRow.months.reduce((sum, month) => sum + month.returned, 0) },
    balancesByGroupMonth.get(`${groupRow.group}\u0000${groupRow.currency}\u0000${last.month}`) || new Map());
    return groupRow;
  }).sort((a, b) => a.group.localeCompare(b.group, "ar") || a.currency.localeCompare(b.currency, "ar"));
  return { rows, warnings };
}

/** Reuse the reconciliation rules, partitioning by ERP customer ID before assigning display names. */
export function analyzeAnnualCustomers(months: CollectionMonthInput[], receipts: CollectionReceipt[] | null,
  directory: Map<string, string>) {
  const codes = new Map<string, string>();
  const names = new Map(directory);
  for (const month of months) for (const row of month.rows) {
    const code = String(row.party || "").trim();
    if (!code) continue;
    codes.set(code, code);
    const name = String(row.customer_name || row.party_name || "").trim();
    if (name && !names.has(code)) names.set(code, name);
  }
  for (const receipt of receipts ?? []) codes.set(receipt.party, receipt.party);
  const report = analyzeCustomerGroupCollections(months, receipts, codes);
  for (const row of report.rows) {
    row.customerCode = row.group;
    const name = names.get(row.customerCode);
    if (name && name !== row.customerCode) row.group = name + " · " + row.customerCode;
  }
  report.rows.sort((a, b) => b.closingDebt - a.closingDebt ||
    a.currency.localeCompare(b.currency) || a.group.localeCompare(b.group, "ar"));
  return report;
}
