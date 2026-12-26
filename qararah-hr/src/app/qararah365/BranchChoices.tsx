"use client";
import { useEffect, useState } from "react";
import { selectedBranches, type Branch } from "@/lib/sales-command";
import { regionOptions } from "@/lib/whatsapp-branch-dialogue-policy";
const tripoli = regionOptions.find((region) => region.number === "11")?.ids ?? [];

export function useSavedBranches(branches: Branch[], key: string) {
  const [ids, setIds] = useState<string[]>();

  useEffect(() => {
    let selection = branches;
    try {
      const stored = JSON.parse(localStorage.getItem(key) || "null");
      if (Array.isArray(stored)) {
        const valid = selectedBranches(branches, stored);
        if (valid.some((b) => b.configured)) selection = valid;
      }
    } catch {
      /* Storage can be disabled. */
    }
    const timer = setTimeout(() => setIds(selection.map((b) => b.id)), 0);
    return () => clearTimeout(timer);
  }, [branches, key]);
  return ids;
}

export function saveBranches(key: string, branches: Branch[], ids: string[]) {
  try {
    if (ids.length === branches.length) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // The current selection still works if storage is disabled.
  }
}

export function BranchChoices({
  branches,
  ids,
  choose,
}: {
  branches: Branch[];
  ids: string[];
  choose: (ids: string[]) => void;
}) {
  return (
    <fieldset className="sc-choices">
      <legend>
        اختيار الفروع · المحدد {ids.length} من {branches.length}
      </legend>
      <div>
        <button type="button" onClick={() => choose(branches.map((b) => b.id))}>
          تحديد الكل
        </button>
        <button type="button" onClick={() => choose(branches.filter((b) => b.id !== "holding").map((b) => b.id))}>
          الكل باستثناء الرئيسي
        </button>
        <button type="button" onClick={() => choose(selectedBranches(branches, tripoli).map((b) => b.id))}>
          فروع طرابلس
        </button>
        <button type="button" onClick={() => choose([])}>
          إلغاء التحديد
        </button>
      </div>
      <div>
        {branches.map((b) => (
          <label key={b.id}>
            <input
              type="checkbox"
              checked={ids.includes(b.id)}
              onChange={(e) => choose(e.target.checked ? [...ids, b.id] : ids.filter((id) => id !== b.id))}
            />
            {b.id === "holding" ? "الرئيسي · " : ""}
            {b.name}
            {!b.configured && " · غير مهيأ"}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
