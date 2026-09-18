import { debounce } from "./utils";

export type SearchInputControllerOptions = {
  input: HTMLInputElement;
  clearButton?: HTMLElement | null;
  debounceMs?: number;
  getActiveQuery: () => string;
  hasResults: () => boolean;
  onSearch: (query: string, explicit: boolean) => void;
  onNavigate: (step: number) => void;
  onClear: () => void;
  onInput?: (value: string) => void;
};

export type SearchInputController = {
  syncQuery: (query: string, force?: boolean) => void;
  setUserEdited: (edited: boolean) => void;
  isUserEdited: () => boolean;
  destroy: () => void;
};

export function createSearchInputController(
  options: SearchInputControllerOptions,
): SearchInputController {
  const { input, clearButton } = options;
  let userEdited = false;

  const updateClear = () => {
    if (clearButton === undefined || clearButton === null) return;
    clearButton.toggleAttribute("hidden", input.value.length === 0);
  };

  const debouncedSearch = debounce(() => {
    options.onSearch(input.value, false);
  }, options.debounceMs ?? 200);

  const onInput = () => {
    userEdited = true;
    updateClear();
    options.onInput?.(input.value);
    debouncedSearch();
  };

  const onClearClick = () => {
    input.value = "";
    userEdited = false;
    updateClear();
    options.onClear();
    input.focus();
  };

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      input.value = "";
      userEdited = false;
      updateClear();
      options.onClear();
      return;
    }

    if (event.key !== "Enter") return;
    event.preventDefault();

    const query = input.value.trim();
    if (
      query.length > 0 &&
      query === options.getActiveQuery() &&
      options.hasResults()
    ) {
      options.onNavigate(event.shiftKey ? -1 : 1);
      return;
    }
    options.onSearch(query, true);
  };

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKeydown);
  if (clearButton !== undefined && clearButton !== null) {
    clearButton.addEventListener("click", onClearClick);
  }
  updateClear();

  return {
    syncQuery(query, force = false) {
      if (userEdited && force === false) return;
      input.value = query;
      userEdited = false;
      updateClear();
    },
    setUserEdited(edited) {
      userEdited = edited;
    },
    isUserEdited() {
      return userEdited;
    },
    destroy() {
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeydown);
      if (clearButton !== undefined && clearButton !== null) {
        clearButton.removeEventListener("click", onClearClick);
      }
      debouncedSearch.cancel();
    },
  };
}
