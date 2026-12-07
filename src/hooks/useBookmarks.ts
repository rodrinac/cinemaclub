import { useEffect, useState } from "react";

import { getBookmarks, subscribeToBookmarks } from "@/api/database";

/**
 * Bookmarked movie IDs, most recently saved first, kept live: any add or
 * remove anywhere in the app re-renders the caller immediately.
 * `undefined` until the first read finishes.
 */
export const useBookmarkIds = (): number[] | undefined => {
  const [ids, setIds] = useState<number[]>();

  useEffect(() => {
    let isActive = true;

    getBookmarks().then((next) => {
      if (isActive) setIds(next);
    });

    const unsubscribe = subscribeToBookmarks((next) => {
      if (isActive) setIds([...next]);
    });

    return () => {
      isActive = false;
      unsubscribe();
    };
  }, []);

  return ids;
};

/** Whether one movie is bookmarked, kept live across screens. */
export const useIsBookmarked = (movieId: number): boolean => {
  const ids = useBookmarkIds();
  return ids?.includes(movieId) ?? false;
};
