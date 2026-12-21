import type { SavedSort } from "@/api/database";
import type { TmdbMovie } from "@/api/tmdb";
import { isMovieRated } from "@/utils/movieRating";

export type SettledPartition<T> = {
  values: T[];
  failedCount: number;
};

/**
 * Splits settled results into successes, in input order, and a failure count.
 * A rejection never drops the values that fulfilled.
 */
export const partitionSettled = <T>(
  results: readonly PromiseSettledResult<T>[],
): SettledPartition<T> => {
  const values: T[] = [];
  let failedCount = 0;

  for (const result of results) {
    if (result.status === "fulfilled") {
      values.push(result.value);
    } else {
      failedCount += 1;
    }
  }

  return { values, failedCount };
};

/** Waits for every task. One rejection does not discard the other results. */
export const settleInOrder = async <T>(
  tasks: readonly Promise<T>[],
): Promise<SettledPartition<T>> => partitionSettled(await Promise.allSettled(tasks));

export const savedMoviesLoadFailureMessage = (failedCount: number): string => {
  const noun = failedCount === 1 ? "movie" : "movies";
  return `${failedCount} saved ${noun} couldn't be loaded`;
};

/**
 * Header copy for how many bookmarks are kept. Zero stays silent so the
 * empty state is the only message, and the count is the bookmark list
 * itself, including movies whose details have not loaded.
 */
export const savedCountLabel = (count: number): string | null => {
  if (count <= 0) return null;
  const noun = count === 1 ? "movie" : "movies";
  return `${count} ${noun} saved`;
};

const compareTitles = (a: TmdbMovie, b: TmdbMovie): number =>
  a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || a.id - b.id;

// Unrated titles sink below every rated one, whatever their zero average.
const ratingScore = (movie: TmdbMovie): number =>
  isMovieRated(movie) ? (movie.vote_average ?? 0) : -1;

/**
 * Orders the loaded Saved cards. `RECENT` keeps the bookmark order (newest
 * first, as the database returns it); the others fall back to title so equal
 * ratings stay in a stable, readable order.
 */
export const sortSavedMovies = (movies: readonly TmdbMovie[], sort: SavedSort): TmdbMovie[] => {
  if (sort === "RECENT") return [...movies];

  const sorted = [...movies];

  if (sort === "TITLE") {
    sorted.sort(compareTitles);
  } else {
    sorted.sort((a, b) => ratingScore(b) - ratingScore(a) || compareTitles(a, b));
  }

  return sorted;
};

/**
 * Keeps the saved movies whose title contains the typed text, ignoring case,
 * accents and surrounding spaces. Blank text keeps everything.
 */
export const filterSavedMovies = (movies: readonly TmdbMovie[], query: string): TmdbMovie[] => {
  const normalize = (value: string): string =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  const needle = normalize(query.trim());
  if (!needle) return [...movies];
  return movies.filter((movie) => normalize(movie.title).includes(needle));
};
