import {
  addBookmark,
  getBookmarks,
  getGenreFilterMode,
  getGenreFilters,
  hasBookmark,
  hasGenreFilter,
  initDB,
  removeBookmark,
  setGenreFilterMode,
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
  });
});
