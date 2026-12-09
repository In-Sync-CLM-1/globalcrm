/**
 * The side-menu items as the sidebar actually draws them for this person and organisation, so the
 * View Controller lists exactly this organisation's menu. Filled in by MenuLink.
 */
export interface MenuEntry { path: string; label: string; section: string; order: number }

const entries = new Map<string, MenuEntry>();
const listeners = new Set<() => void>();
let snapshot: MenuEntry[] = [];

function emit() {
  snapshot = [...entries.values()].sort((a, b) => a.order - b.order);
  listeners.forEach((l) => l());
}

export const menuRegistry = {
  add(e: MenuEntry) {
    const old = entries.get(e.path);
    if (old && old.label === e.label && old.section === e.section && old.order === e.order) return;
    if (old && old.order < e.order) return; // same page linked twice: keep the first place
    entries.set(e.path, e);
    emit();
  },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  get: () => snapshot,
};
