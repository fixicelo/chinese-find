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
  // While an IME is composing, `input.value` holds the raw Latin keystrokes
  // ("xian"), not the candidate the user is about to commit. Searching those
  // fragments makes the counter flicker and can write pinyin into history.
  let composing = false;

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
    if (composing) return;
    options.onInput?.(input.value);
    debouncedSearch();
  };

  const onCompositionStart = () => {
    composing = true;
    debouncedSearch.cancel();
  };

  const onCompositionEnd = () => {
    composing = false;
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
    // Enter is how a candidate is committed in most East Asian IMEs, so the
    // keydown that commits a candidate must not also search/navigate. The
    // keyCode check covers browsers that do not set `isComposing`.
    if (event.isComposing || event.keyCode === 229) return;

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
  input.addEventListener("compositionstart", onCompositionStart);
  input.addEventListener("compositionend", onCompositionEnd);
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
      input.removeEventListener("compositionstart", onCompositionStart);
      input.removeEventListener("compositionend", onCompositionEnd);
      if (clearButton !== undefined && clearButton !== null) {
        clearButton.removeEventListener("click", onClearClick);
      }
      debouncedSearch.cancel();
    },
  };
}
