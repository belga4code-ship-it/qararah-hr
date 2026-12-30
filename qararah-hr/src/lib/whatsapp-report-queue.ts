// Shared by Next's separately bundled timers in the same Node process.
// Only queue callbacks, never retain prepared reports in the promise chain.
const holder = globalThis as typeof globalThis & { qararahReportTail?: Promise<void> };
export function serializeReport<T>(prepare: () => Promise<T>) {
  const task = (holder.qararahReportTail ?? Promise.resolve()).then(prepare);
  holder.qararahReportTail = task.then(() => undefined, () => undefined);
  return task;
}
