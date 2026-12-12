/**
 * The results tab is the side panel's page opened as a normal tab, with the
 * page it should search baked into the URL. Firefox Android has no sidebar,
 * so this is how a phone gets the full, scrollable result list.
 */
export type ResultsTarget = {
  /** The tab whose content script should be searched, or null for a real panel. */
  tabId: number | null;
  /** Initial query, or an empty string when the tab opens idle. */
  query: string;
};

export function readResultsTarget(search: string): ResultsTarget {
  const params = new URLSearchParams(search);
  const rawTabId = params.get("tabId");
  const tabId =
    rawTabId !== null && /^\d+$/.test(rawTabId) ? Number(rawTabId) : null;
  return { tabId, query: (params.get("query") ?? "").trim() };
}

export function resultsTabUrl(options: {
  baseUrl: string;
  tabId: number;
  query?: string;
}): string {
  const url = new URL(options.baseUrl);
  url.searchParams.set("tabId", String(options.tabId));
  const query = (options.query ?? "").trim();
  if (query.length > 0) url.searchParams.set("query", query);
  return url.toString();
}
