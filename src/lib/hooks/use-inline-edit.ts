"use client";

import { useState } from "react";

/**
 * Minimal inline-edit seam: tracks which row (by index) is being edited and its
 * draft text. `beginEdit(index, initial)` opens with the row's current value;
 * `save()` hands `(index, draft)` to `onSave` and closes. The persist itself
 * lives in the caller (e.g. useChatMessages.saveMessageEdit) so this stays
 * presentation-agnostic and reusable. (FE-4, folded into FE-5.)
 */
export function useInlineEdit({ onSave }: { onSave: (index: number, value: string) => void }) {
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");

  function beginEdit(index: number, initial: string) {
    setEditingIndex(index);
    setEditDraft(initial);
  }

  function cancel() {
    setEditingIndex(null);
  }

  function save() {
    if (editingIndex === null) return;
    onSave(editingIndex, editDraft);
    setEditingIndex(null);
  }

  return { editingIndex, editDraft, setEditDraft, beginEdit, cancel, save };
}
