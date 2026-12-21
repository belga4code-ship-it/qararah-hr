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
  cashReceived: number | null; receiptCount: number;
};
export type CollectionGroupRow = {
  group: string; currency: string; months: CollectionMonth[];
  openingDebt: number; closingDebt: number; openingCredit: number; closingCredit: number;
  totalInvoiced: number; totalCashReceived: number | null;
};
export type CollectionAnalysis = { rows: CollectionGroupRow[]; warnings: string[] };

function amount(row: CollectionLedgerRow, key: string) {
  const value = row[`${key}_in_account_currency`] ?? row[key];
  if (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)))
    throw new Error(`حقل ${key} غير متاح في تقرير العملاء؛ لا يمكن اعتماد النتيجة.`);
  return Number(value);
}

export function analyzeCustomerGroupCollections(
  months: CollectionMonthInput[], receipts: CollectionReceipt[] | null,
  customerGroups: Map<string, string>,
): CollectionAnalysis {
  if (!months.length) throw new Error("لا توجد أشهر للتحليل.");
  const warnings: string[] = [];
  const output = new Map<string, CollectionGroupRow>();
  const monthAt = (group: string, currency: string, month: string) => {
    const key = `${group}\u0000${currency}`;
    if (!output.has(key)) output.set(key, { group, currency, months: months.map(item => ({
      month: item.month, to: item.to, openingDebt: 0, closingDebt: 0, openingCredit: 0,
      closingCredit: 0, openingNet: 0, closingNet: 0, invoiced: 0, ledgerPaid: 0,
      returned: 0, otherChanges: 0, cashReceived: receipts ? 0 : null, receiptCount: 0,
    })), openingDebt: 0, closingDebt: 0, openingCredit: 0, closingCredit: 0,
      totalInvoiced: 0, totalCashReceived: receipts ? 0 : null });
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
    groupRow.openingDebt = groupRow.months[0].openingDebt;
    groupRow.openingCredit = groupRow.months[0].openingCredit;
    groupRow.closingDebt = groupRow.months.at(-1)!.closingDebt;
    groupRow.closingCredit = groupRow.months.at(-1)!.closingCredit;
    groupRow.totalInvoiced = groupRow.months.reduce((sum, month) => sum + month.invoiced, 0);
    groupRow.totalCashReceived = receipts ? groupRow.months.reduce((sum, month) => sum + (month.cashReceived ?? 0), 0) : null;
    return groupRow;
  }).sort((a, b) => a.group.localeCompare(b.group, "ar") || a.currency.localeCompare(b.currency, "ar"));
  return { rows, warnings };
}
