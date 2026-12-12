import { getSettings } from "./settings-logic";

export type SearchHistoryEntry = {
  query: string;
  createdAt: number;
};

const STORAGE_KEY = "chineseFindRecentSearches";
const MAX_ENTRIES = 5;

/**
 * Serializes read-modify-write updates within this context.
 *
 * Every mutation below reads the whole list and writes it back. The popup and
 * the side panel can both write at the same time, and two overlapping
 * read-modify-writes lose one of the entries. Chaining them makes each
 * mutation see the previous one's result.
 */
let historyWriteQueue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const queued = historyWriteQueue.then(task, task);
  historyWriteQueue = queued.catch(() => undefined);
  return queued;
}

function normalize(value: unknown): SearchHistoryEntry[] {
  if (Array.isArray(value) === false) return [];
  return value
    .filter(
      (entry): entry is SearchHistoryEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as SearchHistoryEntry).query === "string" &&
        typeof (entry as SearchHistoryEntry).createdAt === "number",
    )
    .slice(0, MAX_ENTRIES);
}

export async function getSearchHistory(): Promise<SearchHistoryEntry[]> {
  try {
    const result = await browser.storage.local.get(STORAGE_KEY);
    return normalize(result?.[STORAGE_KEY]);
  } catch {
    return [];
  }
}

export function addSearchHistory(
  query: string,
): Promise<SearchHistoryEntry[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return getSearchHistory();

  return enqueue(async () => {
    const settings = await getSettings();
    if (settings.saveSearchHistory === false) return getSearchHistory();

    const current = await getSearchHistory();
    const withoutPrefixes = current.filter(
      (entry) =>
        entry.query !== trimmed && trimmed.startsWith(entry.query) === false,
    );
    const next = [
      { query: trimmed, createdAt: Date.now() },
      ...withoutPrefixes,
    ].slice(0, MAX_ENTRIES);

    try {
      await browser.storage.local.set({ [STORAGE_KEY]: next });
    } catch {
      // History is best-effort; never block search on storage errors.
    }
    return next;
  });
}

export function removeSearchHistory(
  query: string,
): Promise<SearchHistoryEntry[]> {
  return enqueue(async () => {
    const current = await getSearchHistory();
    const next = current.filter((entry) => entry.query !== query);
    try {
      await browser.storage.local.set({ [STORAGE_KEY]: next });
    } catch {
      // Ignore storage failures.
    }
    return next;
  });
}

export function clearSearchHistory(): Promise<void> {
  return enqueue(async () => {
    try {
      await browser.storage.local.remove(STORAGE_KEY);
    } catch {
      // Ignore storage failures.
    }
  });
}
