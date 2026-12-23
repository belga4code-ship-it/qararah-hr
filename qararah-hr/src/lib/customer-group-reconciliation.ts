export type ReconciliationMonth = {
  openingNet: number; closingNet: number; invoiced: number; ledgerPaid: number;
  returned: number; otherChanges: number; cashReceived: number | null;
};

/** Amounts remain separated by group and currency. Other changes are signed, not classified transactions. */
export function summarizeGroupReconciliation(months: ReconciliationMonth[]) {
  if (!months.length) throw new Error("لا توجد أشهر للمطابقة.");
  const sum = (field: "invoiced" | "ledgerPaid" | "returned" | "otherChanges") =>
    months.reduce((total, month) => total + month[field], 0);
  const openingNet = months[0].openingNet;
  const closingNet = months[months.length - 1].closingNet;
  const invoiced = sum("invoiced"), ledgerPaid = sum("ledgerPaid"), returned = sum("returned"), otherChanges = sum("otherChanges");
  const cashReceived = months.some(month => month.cashReceived === null) ? null :
    months.reduce((total, month) => total + (month.cashReceived ?? 0), 0);
  const calculatedClosing = openingNet + invoiced - ledgerPaid - returned + otherChanges;
  return { openingNet, closingNet, invoiced, ledgerPaid, returned, otherChanges, cashReceived,
    calculatedClosing, continuityDifference: closingNet - calculatedClosing,
    receiptDifference: cashReceived === null ? null : ledgerPaid - cashReceived };
}
