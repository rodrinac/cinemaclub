import type { TmdbMovie } from "../src/api/tmdb/models";
import {
  partitionSettled,
  savedCountLabel,
  savedMoviesLoadFailureMessage,
  settleInOrder,
  sortSavedMovies,
  filterSavedMovies,
} from "../src/pages/Saved/loadSavedMovies";

const rejected = (reason: string): Promise<never> => {
  const task = Promise.reject(new Error(reason));
  task.catch(() => undefined);
  return task;
};

describe("partitionSettled", () => {
  it("returns every value when all succeed", () => {
    const results: PromiseSettledResult<string>[] = [
      { status: "fulfilled", value: "first" },
      { status: "fulfilled", value: "second" },
    ];

    expect(partitionSettled(results)).toEqual({
      values: ["first", "second"],
      failedCount: 0,
    });
  });

  it("keeps successful values in input order and counts failures", () => {
    const results: PromiseSettledResult<number>[] = [
      { status: "rejected", reason: new Error("removed") },
      { status: "fulfilled", value: 20 },
      { status: "rejected", reason: new Error("offline") },
      { status: "fulfilled", value: 40 },
    ];

    expect(partitionSettled(results)).toEqual({
      values: [20, 40],
      failedCount: 2,
    });
  });

  it("counts every result as failed when none succeed", () => {
    const results: PromiseSettledResult<string>[] = [
      { status: "rejected", reason: new Error("missing") },
      { status: "rejected", reason: new Error("timeout") },
    ];

    expect(partitionSettled(results)).toEqual({
      values: [],
      failedCount: 2,
    });
  });
});

describe("settleInOrder", () => {
  it("returns every value when all succeed", async () => {
    await expect(settleInOrder([Promise.resolve("a"), Promise.resolve("b")])).resolves.toEqual({
      values: ["a", "b"],
      failedCount: 0,
    });
  });

  it("keeps successful values in input order and counts failures", async () => {
    await expect(
      settleInOrder([
        rejected("removed"),
        Promise.resolve("kept-first"),
        rejected("offline"),
        Promise.resolve("kept-second"),
      ]),
    ).resolves.toEqual({
      values: ["kept-first", "kept-second"],
      failedCount: 2,
    });
  });

  it("counts every result as failed when none succeed", async () => {
    await expect(settleInOrder([rejected("missing"), rejected("timeout")])).resolves.toEqual({
      values: [],
      failedCount: 2,
    });
  });
});

describe("savedCountLabel", () => {
  it("stays silent when nothing is saved", () => {
    expect(savedCountLabel(0)).toBeNull();
  });

  it("uses the singular copy for one movie", () => {
    expect(savedCountLabel(1)).toBe("1 movie saved");
  });

  it("uses the plural copy for more than one movie", () => {
    expect(savedCountLabel(3)).toBe("3 movies saved");
  });
});

describe("savedMoviesLoadFailureMessage", () => {
  it("uses the singular copy for one failure", () => {
    expect(savedMoviesLoadFailureMessage(1)).toBe("1 saved movie couldn't be loaded");
  });

  it("uses the plural copy for more than one failure", () => {
    expect(savedMoviesLoadFailureMessage(3)).toBe("3 saved movies couldn't be loaded");
  });
});

const savedMovie = (
  id: number,
  title: string,
  voteAverage = 7.5,
  voteCount = 100,
): TmdbMovie => ({ id, title, vote_average: voteAverage, vote_count: voteCount }) as TmdbMovie;

describe("sortSavedMovies", () => {
  const recent = [
    savedMovie(3, "Prism City"),
    savedMovie(1, "Neon Orbit"),
    savedMovie(2, "Spider-Verse Echo"),
  ];

  it("keeps bookmark order for recently saved and leaves the input alone", () => {
    const result = sortSavedMovies(recent, "RECENT");

    expect(result).toEqual(recent);
    expect(result).not.toBe(recent);
  });

  it("sorts by title without caring about case", () => {
    const movies = [
      savedMovie(1, "the Batman"),
      savedMovie(2, "Alien"),
      savedMovie(3, "Dune"),
    ];

    expect(sortSavedMovies(movies, "TITLE").map((movie) => movie.title)).toEqual([
      "Alien",
      "Dune",
      "the Batman",
    ]);
  });

  it("sorts by rating, keeps unrated last, and breaks ties by title", () => {
    const movies = [
      savedMovie(1, "Low", 4),
      savedMovie(2, "Unrated", 0, 0),
      savedMovie(3, "Zebra", 8),
      savedMovie(4, "Alpha", 8),
    ];

    expect(sortSavedMovies(movies, "RATING").map((movie) => movie.title)).toEqual([
      "Alpha",
      "Zebra",
      "Low",
      "Unrated",
    ]);
  });

  it("does not mutate the input for title or rating order", () => {
    const movies = [...recent];
    sortSavedMovies(movies, "TITLE");
    sortSavedMovies(movies, "RATING");

    expect(movies).toEqual(recent);
  });
});

describe("filterSavedMovies", () => {
  const movies = [
    { id: 1, title: "Amélie" },
    { id: 2, title: "Neon Orbit" },
  ] as never[];

  it("matches ignoring case, accents and spaces", () => {
    expect(filterSavedMovies(movies, "  AMELIE ").map((m) => m.id)).toEqual([1]);
    expect(filterSavedMovies(movies, "orb").map((m) => m.id)).toEqual([2]);
  });

  it("keeps everything for blank text and nothing for no match", () => {
    expect(filterSavedMovies(movies, "   ")).toHaveLength(2);
    expect(filterSavedMovies(movies, "zzz")).toHaveLength(0);
  });
});
