import {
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
} from "../src/api/database";
import { resetMockMMKV } from "./mocks/react-native-mmkv";

describe("Database API (MMKV-backed)", () => {
  beforeEach(async () => {
    resetMockMMKV();
    await initDB();
  });

  describe("Bookmarks", () => {
    it("should list bookmarks most recently saved first", async () => {
      await addBookmark({ id: 1, title: "First" } as any);
      await addBookmark({ id: 2, title: "Second" } as any);
      await addBookmark({ id: 3, title: "Third" } as any);
      await removeBookmark({ id: 2, title: "Second" } as any);

      expect(await getBookmarks()).toEqual([3, 1]);
    });

    it("should add, check, and remove a movie bookmark", async () => {
      const movie = { id: 550, title: "Fight Club" } as any;

      expect(await hasBookmark(movie)).toBe(false);

      await addBookmark(movie);
      expect(await hasBookmark(movie)).toBe(true);

      // Adding duplicate bookmark should be idempotent
      await addBookmark(movie);
      expect(await hasBookmark(movie)).toBe(true);

      await removeBookmark(movie);
      expect(await hasBookmark(movie)).toBe(false);
    });

    it("should notify subscribers in most-recent-first order on every change", async () => {
      const snapshots: number[][] = [];
      const unsubscribe = subscribeToBookmarks((ids) => snapshots.push(ids));

      await addBookmark({ id: 1, title: "First" } as any);
      await addBookmark({ id: 2, title: "Second" } as any);
      await removeBookmark({ id: 1, title: "First" } as any);

      expect(snapshots).toEqual([[1], [2, 1], [2]]);

      unsubscribe();
      await addBookmark({ id: 3, title: "Third" } as any);
      expect(snapshots).toHaveLength(3);
    });

    it("should not notify subscribers when re-adding an existing bookmark", async () => {
      const snapshots: number[][] = [];
      const unsubscribe = subscribeToBookmarks((ids) => snapshots.push(ids));

      await addBookmark({ id: 7, title: "Existing" } as any);
      await addBookmark({ id: 7, title: "Existing" } as any);

      expect(snapshots).toEqual([[7]]);
      unsubscribe();
    });
  });

  describe("Genre Filters", () => {
    it("should toggle genre filter and get active filters", async () => {
      const genre = { id: 28, name: "Action" };

      expect(await hasGenreFilter(genre)).toBe(false);
      expect(await getGenreFilters()).toEqual([]);

      await toggleGenreFilter(genre);
      expect(await hasGenreFilter(genre)).toBe(true);
      expect(await getGenreFilters()).toEqual([28]);

      // Toggling again removes it
      await toggleGenreFilter(genre);
      expect(await hasGenreFilter(genre)).toBe(false);
      expect(await getGenreFilters()).toEqual([]);
    });

    it("should get and set genre filter mode", async () => {
      expect(await getGenreFilterMode()).toBe("UNDEFINED");

      await setGenreFilterMode("EXCLUDING");
      expect(await getGenreFilterMode()).toBe("EXCLUDING");

      await setGenreFilterMode("INCLUDING");
      expect(await getGenreFilterMode()).toBe("INCLUDING");
    });

    it("should persist genre filter mode without selected genres", async () => {
      expect(await getGenreFilters()).toEqual([]);
      expect(await getGenreFilterMode()).toBe("UNDEFINED");

      await setGenreFilterMode("EXCLUDING");
      expect(await getGenreFilterMode()).toBe("EXCLUDING");
      expect(await getGenreFilters()).toEqual([]);

      await initDB();
      expect(await getGenreFilterMode()).toBe("EXCLUDING");
      expect(await getGenreFilters()).toEqual([]);
    });

    it("should clear all selected genre filters", async () => {
      await toggleGenreFilter({ id: 28, name: "Action" });
      await toggleGenreFilter({ id: 18, name: "Drama" });
      expect(await getGenreFilters()).toEqual([28, 18]);

      await clearGenreFilters();
      expect(await getGenreFilters()).toEqual([]);
      expect(await hasGenreFilter({ id: 28, name: "Action" })).toBe(false);
    });
  });

  describe("Recent searches", () => {
    it("should list searches most recent first", async () => {
      await addRecentSearch("Dune");
      await addRecentSearch("Arrival");
      await addRecentSearch("Heat");

      expect(await getRecentSearches()).toEqual(["Heat", "Arrival", "Dune"]);
    });

    it("should trim, collapse whitespace, and ignore blank queries", async () => {
      await addRecentSearch("  blade   runner  ");
      await addRecentSearch("   ");

      expect(await getRecentSearches()).toEqual(["blade runner"]);
    });

    it("should move a repeated search to the front instead of duplicating it", async () => {
      await addRecentSearch("Alien");
      await addRecentSearch("Aliens");
      await addRecentSearch("alien");

      expect(await getRecentSearches()).toEqual(["alien", "Aliens"]);
    });

    it("should keep only the eight most recent searches", async () => {
      for (let index = 1; index <= 10; index += 1) {
        await addRecentSearch(`Movie ${index}`);
      }

      const searches = await getRecentSearches();
      expect(searches).toHaveLength(8);
      expect(searches[0]).toBe("Movie 10");
      expect(searches[7]).toBe("Movie 3");
    });

    it("should clear every recent search", async () => {
      await addRecentSearch("Dune");
      await clearRecentSearches();

      expect(await getRecentSearches()).toEqual([]);
    });

    it("should remove one search and keep the rest in order", async () => {
      await addRecentSearch("Dune");
      await addRecentSearch("Arrival");
      await addRecentSearch("Heat");

      const remaining = await removeRecentSearch("Arrival");

      expect(remaining).toEqual(["Heat", "Dune"]);
      expect(await getRecentSearches()).toEqual(["Heat", "Dune"]);
    });

    it("should match the removed search case-insensitively and trimmed", async () => {
      await addRecentSearch("blade runner");

      await removeRecentSearch("  Blade Runner  ");

      expect(await getRecentSearches()).toEqual([]);
    });

    it("should leave the list alone when the search is unknown", async () => {
      await addRecentSearch("Dune");

      const remaining = await removeRecentSearch("Nope");

      expect(remaining).toEqual(["Dune"]);
    });

    it("should keep searches after the storage handle is reset", async () => {
      await addRecentSearch("Dune");
      await initDB();

      expect(await getRecentSearches()).toEqual(["Dune"]);
    });
  });

  describe("Saved sort", () => {
    it("should default to recently saved", async () => {
      expect(await getSavedSort()).toBe("RECENT");
    });

    it("should persist the selected order across a storage reset", async () => {
      await setSavedSort("TITLE");
      expect(await getSavedSort()).toBe("TITLE");

      await initDB();
      expect(await getSavedSort()).toBe("TITLE");

      await setSavedSort("RATING");
      expect(await getSavedSort()).toBe("RATING");
    });
  });
});
