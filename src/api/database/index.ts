import { createMMKV } from "react-native-mmkv";
import { TmdbGenre, TmdbMovie } from "../tmdb";

export type GenreFilterMode = "INCLUDING" | "EXCLUDING" | "UNDEFINED";

/** How the Saved list is ordered: newest first, A–Z, or best rated first. */
export type SavedSort = "RECENT" | "TITLE" | "RATING";

const DEFAULT_SAVED_SORT: SavedSort = "RECENT";
const SAVED_SORTS: readonly SavedSort[] = ["RECENT", "TITLE", "RATING"];

const BOOKMARKS_KEY = "movie_bookmarks";
const GENRE_FILTERS_KEY = "genre_filters";
const GENRE_FILTER_MODE_KEY = "genre_filter_mode";
const RECENT_SEARCHES_KEY = "recent_searches";
const SAVED_SORT_KEY = "saved_sort";

/** How many distinct searches the Search screen remembers. */
const MAX_RECENT_SEARCHES = 8;

/** Collapses runs of whitespace so the same search is never stored twice. */
const normalizeSearchQuery = (query: string): string => query.trim().replace(/\s+/g, " ");

let storage: ReturnType<typeof createMMKV> | null = null;

const getStorage = () => {
  if (!storage) {
    storage = createMMKV({ id: "cinema-club" });
  }

  return storage;
};

const readJsonArray = <T>(key: string): T[] => {
  const raw = getStorage().getString(key);

  if (!raw) return [];

  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeJsonArray = <T>(key: string, value: T[]) => {
  getStorage().set(key, JSON.stringify(value));
};

/**
 * Resets the MMKV storage handle. Kept for API parity with the previous
 * expo-sqlite based module (tests call this between cases), but MMKV itself
 * needs no schema/migration work on init.
 */
const initDB = async () => {
  storage = null;
  getStorage();
};

type BookmarkListener = (ids: number[]) => void;

const bookmarkListeners = new Set<BookmarkListener>();

/**
 * Notifies every mounted bookmark consumer with the current IDs, most
 * recently saved first. Listeners are called synchronously so a toggle and
 * the UI update happen in the same tick.
 */
const emitBookmarks = () => {
  const ids = readJsonArray<number>(BOOKMARKS_KEY).reverse();
  bookmarkListeners.forEach((listener) => listener(ids));
};

/**
 * Subscribes to bookmark changes made anywhere in the app. Returns an
 * unsubscribe function; bookmark state is read once by the caller.
 */
const subscribeToBookmarks = (listener: BookmarkListener): (() => void) => {
  bookmarkListeners.add(listener);
  return () => {
    bookmarkListeners.delete(listener);
  };
};

const hasBookmark = async (movie: Pick<TmdbMovie, "id">): Promise<boolean> => {
  const bookmarks = readJsonArray<number>(BOOKMARKS_KEY);
  return bookmarks.includes(movie.id);
};

/** Bookmarked movie IDs, most recently saved first. */
const getBookmarks = async (): Promise<number[]> => {
  return readJsonArray<number>(BOOKMARKS_KEY).reverse();
};

const addBookmark = async (movie: TmdbMovie) => {
  const bookmarks = readJsonArray<number>(BOOKMARKS_KEY);

  if (!bookmarks.includes(movie.id)) {
    writeJsonArray(BOOKMARKS_KEY, [...bookmarks, movie.id]);
    emitBookmarks();
  }
};

const removeBookmark = async (movie: TmdbMovie) => {
  const bookmarks = readJsonArray<number>(BOOKMARKS_KEY);
  writeJsonArray(
    BOOKMARKS_KEY,
    bookmarks.filter((id) => id !== movie.id),
  );
  emitBookmarks();
};

const hasGenreFilter = async (genre: TmdbGenre): Promise<boolean> => {
  const filters = readJsonArray<number>(GENRE_FILTERS_KEY);
  return filters.includes(genre.id);
};

const toggleGenreFilter = async (genre: TmdbGenre) => {
  const filters = readJsonArray<number>(GENRE_FILTERS_KEY);

  if (filters.includes(genre.id)) {
    writeJsonArray(
      GENRE_FILTERS_KEY,
      filters.filter((id) => id !== genre.id),
    );
  } else {
    writeJsonArray(GENRE_FILTERS_KEY, [...filters, genre.id]);
  }
};

const clearGenreFilters = async () => {
  getStorage().remove(GENRE_FILTERS_KEY);
};

const getGenreFilterMode = async (): Promise<GenreFilterMode> => {
  const mode = getStorage().getString(GENRE_FILTER_MODE_KEY);
  return (mode as GenreFilterMode) ?? "UNDEFINED";
};

const getGenreFilters = async (): Promise<number[]> => {
  return readJsonArray<number>(GENRE_FILTERS_KEY);
};

const setGenreFilterMode = async (mode: GenreFilterMode) => {
  getStorage().set(GENRE_FILTER_MODE_KEY, mode);
};

/** Persisted order for the Saved list. Unknown or missing values fall back to newest first. */
const getSavedSort = async (): Promise<SavedSort> => {
  const savedSort = getStorage().getString(SAVED_SORT_KEY);

  return SAVED_SORTS.includes(savedSort as SavedSort)
    ? (savedSort as SavedSort)
    : DEFAULT_SAVED_SORT;
};

const setSavedSort = async (sort: SavedSort) => {
  getStorage().set(SAVED_SORT_KEY, sort);
};

/** Recent search terms, most recent first. */
const getRecentSearches = async (): Promise<string[]> => {
  return readJsonArray<string>(RECENT_SEARCHES_KEY).filter(
    (query): query is string => typeof query === "string",
  );
};

/**
 * Records a submitted search and returns the updated list, most recent first.
 * Blank queries are ignored, a repeat moves the term to the front instead of
 * duplicating it (case-insensitively), and the list is capped.
 */
const addRecentSearch = async (query: string): Promise<string[]> => {
  const normalized = normalizeSearchQuery(query);

  if (!normalized) {
    return getRecentSearches();
  }

  const previous = await getRecentSearches();
  const deduped = previous.filter((entry) => entry.toLowerCase() !== normalized.toLowerCase());
  const next = [normalized, ...deduped].slice(0, MAX_RECENT_SEARCHES);

  writeJsonArray(RECENT_SEARCHES_KEY, next);
  return next;
};

/**
 * Drops one recent search (case-insensitively) and returns the updated list.
 * Unknown terms are a no-op, so a stale chip cannot remove anything else.
 */
const removeRecentSearch = async (query: string): Promise<string[]> => {
  const normalized = normalizeSearchQuery(query).toLowerCase();
  const previous = await getRecentSearches();
  const next = previous.filter((entry) => entry.toLowerCase() !== normalized);

  writeJsonArray(RECENT_SEARCHES_KEY, next);
  return next;
};

const clearRecentSearches = async () => {
  getStorage().remove(RECENT_SEARCHES_KEY);
};

export {
  addBookmark,
  addRecentSearch,
  clearGenreFilters,
  clearRecentSearches,
  getBookmarks,
  getGenreFilterMode,
  getGenreFilters,
  getRecentSearches,
  getSavedSort,
  hasBookmark,
  hasGenreFilter,
  initDB,
  removeBookmark,
  removeRecentSearch,
  setGenreFilterMode,
  setSavedSort,
  subscribeToBookmarks,
  toggleGenreFilter,
};
