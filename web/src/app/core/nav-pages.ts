import type { IconName } from '../shared/icon';

/** Pages of the sidebar navigation in their default order (the first one is the start page). */
export const NAV_PAGES = [
  { id: 'repositories', label: 'Repositories', icon: 'repo' },
  { id: 'machines', label: 'Machines', icon: 'box' },
  { id: 'docker', label: 'Docker', icon: 'container' },
  { id: 'home-assistant', label: 'Home Assistant', icon: 'home' },
  { id: 'vulnerabilities', label: 'Vulnerabilities', icon: 'shield' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
] as const satisfies readonly { id: string; label: string; icon: IconName }[];

export type NavPageId = (typeof NAV_PAGES)[number]['id'];
export type NavPage = (typeof NAV_PAGES)[number];

export const DEFAULT_NAV_ORDER: readonly NavPageId[] = NAV_PAGES.map((p) => p.id);

const isNavPageId = (id: unknown): id is NavPageId =>
  (DEFAULT_NAV_ORDER as readonly unknown[]).includes(id);

/**
 * A saved order cleaned up: unknown and repeated pages are dropped, pages it does not mention yet (added in a newer
 * version) go to their default place – right after the page that comes before them in the default order – so Settings
 * stays at the bottom.
 */
export function normalizeNavOrder(value: unknown): NavPageId[] {
  const order = Array.isArray(value)
    ? value.filter((id: unknown, i): id is NavPageId => isNavPageId(id) && value.indexOf(id) === i)
    : [];
  DEFAULT_NAV_ORDER.forEach((id, i) => {
    if (!order.includes(id))
      order.splice(i === 0 ? 0 : order.indexOf(DEFAULT_NAV_ORDER[i - 1]!) + 1, 0, id);
  });
  return order;
}

/** Settings cannot be hidden: it is where pages are shown again. */
export const ALWAYS_SHOWN: NavPageId = 'settings';

/** Saved hidden pages cleaned up: known pages only, once each, never Settings. */
export function normalizeHiddenPages(value: unknown): NavPageId[] {
  return Array.isArray(value)
    ? value.filter(
        (id: unknown, i): id is NavPageId =>
          isNavPageId(id) && id !== ALWAYS_SHOWN && value.indexOf(id) === i,
      )
    : [];
}
