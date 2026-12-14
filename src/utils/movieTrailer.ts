import type { TmdbVideo } from "@/api/tmdb/models";

const YOUTUBE_SITE_PATTERN = /^youtube$/i;
const YOUTUBE_VIDEO_KEY_PATTERN = /^[A-Za-z0-9_-]{11}$/;

export const isValidYouTubeVideoKey = (key: unknown): key is string =>
  typeof key === "string" && YOUTUBE_VIDEO_KEY_PATTERN.test(key);

const isValidYouTubeTrailerVideo = (video: TmdbVideo): boolean =>
  Boolean(video) &&
  (video.type === "Teaser" || video.type === "Trailer") &&
  typeof video.site === "string" &&
  YOUTUBE_SITE_PATTERN.test(video.site) &&
  isValidYouTubeVideoKey(video.key);

// Studios label vertical social Shorts as "Teaser" on TMDB, and TMDB has no
// orientation field, so full "Trailer" uploads are ranked first to get a
// landscape video whenever one exists.
const rankTrailer = (video: TmdbVideo) =>
  (video.type === "Trailer" ? 4 : 0) +
  (typeof video.name === "string" && /trailer/i.test(video.name) ? 2 : 0);

const publishedAtMs = (video: TmdbVideo) => new Date(video.published_at).getTime() || 0;

export const pickMovieTrailer = (videos: TmdbVideo[] | undefined) =>
  (videos ?? [])
    .filter(isValidYouTubeTrailerVideo)
    .sort((a, b) => rankTrailer(b) - rankTrailer(a) || publishedAtMs(b) - publishedAtMs(a))[0];

export const buildYouTubeEmbedUrl = (key: string): string | undefined =>
  isValidYouTubeVideoKey(key)
    ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&playsinline=1&fs=1`
    : undefined;

export const buildYouTubeWatchUrl = (key: string): string | undefined =>
  isValidYouTubeVideoKey(key)
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(key)}`
    : undefined;
