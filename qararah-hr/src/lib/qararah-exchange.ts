export function tripoliDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Tripoli", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function calculateReplacement(usd: number, rate: number, percentage: number, mode: "markup" | "margin") {
  if (![usd, rate, percentage].every(Number.isFinite) || usd <= 0 || rate <= 0 || percentage < 0 ||
      (mode === "margin" && percentage >= 100)) return null;
  const cost = usd * rate;
  const price = mode === "margin" ? cost / (1 - percentage / 100) : cost * (1 + percentage / 100);
  return { cost, price, profit: price - cost };
}
