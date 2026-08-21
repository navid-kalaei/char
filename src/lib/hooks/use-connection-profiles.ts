"use client";

import { useState } from "react";
import type { useRouter } from "next/navigation";
import { apiSend } from "@/lib/api-client";
import type { ConnectionProfile, ConnectionSettings } from "@/lib/settings/settings";
import { CONNECTION_ACTIVE_API, SETTINGS_API } from "@/lib/api-urls";

/**
 * The saved-connections feature: the profile list + its switch/rename/delete
 * operations and the small bits of UI state they need (renaming, "save as
 * new"). The form owns the live connection; this hook owns the roster. Side
 * effects that touch the live form (loading a switched/fallback profile into
 * it) go through `onActivate`; switch additionally clears the saved-status pill
 * via `onClearSaved`; errors surface through `onError` (the form renders them).
 */
export function useConnectionProfiles({
  initialProfiles,
  initialActiveId,
  router,
  onActivate,
  onClearSaved,
  onError,
}: {
  initialProfiles: ConnectionProfile[];
  initialActiveId: string;
  router: ReturnType<typeof useRouter>;
  onActivate: (connection: ConnectionSettings) => void;
  onClearSaved: () => void;
  onError: (message: string) => void;
}) {
  const [profiles, setProfiles] = useState<ConnectionProfile[]>(initialProfiles);
  const [activeId, setActiveId] = useState(initialActiveId);
  const [switching, setSwitching] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // Switch the live connection to a saved profile and load it into the form for
  // editing. Mirrors the chat-header switcher — clicking a profile here makes it
  // active immediately (server-side), no separate Save needed to switch.
  async function switchToProfile(p: ConnectionProfile) {
    setSwitching(p.id);
    try {
      await apiSend("POST", CONNECTION_ACTIVE_API, { profileId: p.id });
      onActivate(p.connection);
      setActiveId(p.id);
      onClearSaved();
    } catch {
      onError("Couldn't switch connection. Try again in a moment.");
    } finally {
      setSwitching(null);
    }
  }

  // Persist a profile-list change (rename/delete) without touching the live
  // connection — unless the active profile was removed (then switch to a fallback).
  async function putProfiles(
    nextProfiles: ConnectionProfile[],
    nextActiveId: string,
    connection?: ConnectionSettings,
  ) {
    await apiSend("PUT", SETTINGS_API, {
      connectionProfiles: nextProfiles,
      activeProfileId: nextActiveId,
      ...(connection ? { connection } : {}),
    });
    setProfiles(nextProfiles);
    setActiveId(nextActiveId);
  }

  async function renameProfile(id: string, name: string) {
    const next = profiles.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
    try {
      await putProfiles(next, activeId);
      setRenamingId(null);
    } catch {
      onError("Couldn't rename the connection. Try again.");
    }
  }

  async function deleteProfile(id: string) {
    const next = profiles.filter((p) => p.id !== id);
    // Deleting the active connection: fall back to the first remaining one and
    // make it live so the chat is never left pointing at a deleted profile.
    const fallback = id === activeId ? next[0] ?? null : null;
    const nextActiveId = id === activeId ? fallback?.id ?? "" : activeId;
    try {
      await putProfiles(next, nextActiveId, fallback?.connection);
      if (fallback) onActivate(fallback.connection);
      router.refresh();
    } catch {
      onError("Couldn't delete the connection. Try again.");
    }
  }

  return {
    profiles,
    activeId,
    setProfiles,
    setActiveId,
    switching,
    naming,
    setNaming,
    newName,
    setNewName,
    renamingId,
    setRenamingId,
    renameValue,
    setRenameValue,
    switchToProfile,
    renameProfile,
    deleteProfile,
  };
}
