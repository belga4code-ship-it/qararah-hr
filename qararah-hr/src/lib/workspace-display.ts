// Presentation only. Apply after the existing role and report access checks.
export function usesManagerMenu(email?: string | null) {
  return email?.trim().toLowerCase() === "mfk@qararah.test";
}

export function workspaceMenu<T extends { href: string; label: string }>(items: T[], compact: boolean) {
  if (!compact) return items;
  return items
    .filter(({ href }) => href === "/" || href === "/attendance" ||
      href === "/qararah365" || (href.startsWith("/qararah365/") && href !== "/qararah365/sync"))
    .map(item => item.href === "/attendance" ? { ...item, label: "البصمة" } : item);
}
