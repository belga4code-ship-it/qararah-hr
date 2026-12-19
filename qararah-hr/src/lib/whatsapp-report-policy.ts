export const normalizePhone = (value: string) => {
  const digits = value.replace(/\D/g, "");
  return /^\d{8,15}$/.test(digits) && !digits.startsWith("0") ? `+${digits}` : "";
};
export const normalizeCommand = (value: string) => value.normalize("NFKC").replace(/[\u064B-\u065F\u0670]/g, "")
  .replace(/\s+/g, " ").trim();
export const isHelpCommand = (value: string) => ["مساعدة", "قائمة"].includes(normalizeCommand(value));

export function canRunCommand(user: { enabled: boolean; branch_id: string; allowed_commands: string[] } | null,
  command: { phrase: string; branch_id: string; enabled: boolean } | null) {
  return Boolean(user?.enabled && command?.enabled && user.allowed_commands.includes(command.phrase) &&
    (user.branch_id === "holding" || user.branch_id === command.branch_id));
}

export function allowedReportCommands(user: { enabled: boolean; branch_id: string; allowed_commands: string[] } | null,
  commands: { phrase: string; branch_id: string; report_key: string; enabled: boolean }[]) {
  const preferred = new Map<string, string>();
  for (const command of commands) {
    if (!canRunCommand(user, command)) continue;
    const key = `${command.report_key}:${command.branch_id}`;
    const previous = preferred.get(key);
    if (!previous || command.phrase.length < previous.length) preferred.set(key, command.phrase);
  }
  return [...preferred.values()];
}
