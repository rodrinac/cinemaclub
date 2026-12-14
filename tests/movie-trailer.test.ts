import type { TmdbVideo } from "../src/api/tmdb/models";
import {
  buildYouTubeEmbedUrl,
  buildYouTubeWatchUrl,
  pickMovieTrailer,
} from "../src/utils/movieTrailer";

const video = (overrides: Partial<TmdbVideo>): TmdbVideo => ({
  id: overrides.key ?? "id",
  iso_3166_1: "US",
  iso_639_1: "en",
  key: "dQw4w9WgXcQ",
  name: "Video",
  site: "YouTube",
  size: 1080,
  type: "Teaser",
  published_at: "2026-01-01T00:00:00.000Z",
  ...overrides,
});

describe("pickMovieTrailer", () => {
  it("prefers a full trailer over newer teasers, which are often vertical Shorts", () => {
    const videos = [
      video({ key: "shortTeaser", name: "Time Go", published_at: "2026-05-08T00:00:00.000Z" }),
      video({
        key: "officialTrl",
        type: "Trailer",
        name: "Official Trailer",
        published_at: "2025-06-30T00:00:00.000Z",
      }),
      video({
        key: "ab-CD_12345",
        type: "Trailer",
        name: "Final Trailer",
        published_at: "2026-02-08T00:00:00.000Z",
      }),
      video({
        key: "sneakPeak11",
        type: "Trailer",
        name: "Final Sneak Peak",
        published_at: "2026-03-05T00:00:00.000Z",
      }),
      video({
        key: "officialClp",
        type: "Clip",
        name: "Official Clip",
        published_at: "2026-09-26T00:00:00.000Z",
      }),
    ];

    expect(pickMovieTrailer(videos)?.key).toBe("ab-CD_12345");
  });

  it("falls back to the newest YouTube teaser and ignores other sites", () => {
    const videos = [
      video({ key: "oldTeaser11", published_at: "2025-01-01T00:00:00.000Z" }),
      video({ key: "newTeaser11", published_at: "2025-06-01T00:00:00.000Z" }),
      video({
        key: "vimeoTrl111",
        type: "Trailer",
        site: "Vimeo",
        published_at: "2025-07-01T00:00:00.000Z",
      }),
    ];

    expect(pickMovieTrailer(videos)?.key).toBe("newTeaser11");
  });

  it("rejects malformed or adversarial trailer keys and falls back to the next valid video", () => {
    const invalidKeys = [
      "../redirect",
      "dQw4w9WgXcQ?enablejsapi=1",
      "abc&foo=bar",
      "dQw4w9WgXcQ#t=10",
      "dQw4w9WgXc ",
      "",
      "short",
      "twelvechars1",
      12345 as unknown as string,
    ];

    const videos = [
      ...invalidKeys.map((key, index) =>
        video({
          id: `invalid-${index}`,
          key,
          type: "Trailer",
          name: "Official Trailer",
          published_at: "2026-08-01T00:00:00.000Z",
        }),
      ),
      video({
        id: "valid-fallback",
        key: "validKey_12",
        type: "Teaser",
        published_at: "2025-01-01T00:00:00.000Z",
      }),
    ];

    expect(pickMovieTrailer(videos)?.key).toBe("validKey_12");
    expect(pickMovieTrailer(videos.slice(0, invalidKeys.length))).toBeUndefined();
  });

  it("requires an exact case-insensitive YouTube site match", () => {
    const videos = [
      video({ key: "badSite1111", type: "Trailer", site: "not-youtube" }),
      video({ key: "badSite2222", type: "Trailer", site: "youtube.evil.com" }),
      video({ key: "badSite3333", type: "Trailer", site: "YouTube " }),
      video({ key: "goodSite111", type: "Teaser", site: "youtube" }),
    ];

    expect(pickMovieTrailer(videos)?.key).toBe("goodSite111");
  });

  it("returns undefined when there is nothing playable", () => {
    expect(pickMovieTrailer(undefined)).toBeUndefined();
    expect(pickMovieTrailer([video({ type: "Featurette" })])).toBeUndefined();
  });
});

describe("YouTube trailer URL builders", () => {
  it("builds privacy-enhanced embed and watch URLs for valid keys", () => {
    expect(buildYouTubeEmbedUrl("ab-CD_12345")).toBe(
      "https://www.youtube-nocookie.com/embed/ab-CD_12345?autoplay=1&playsinline=1&fs=1",
    );
    expect(buildYouTubeWatchUrl("ab-CD_12345")).toBe(
      "https://www.youtube.com/watch?v=ab-CD_12345",
    );
  });

  it("returns undefined for invalid or adversarial keys", () => {
    for (const invalidKey of ["../redirect", "dQw4w9WgXcQ?enablejsapi=1", "short", ""]) {
      expect(buildYouTubeEmbedUrl(invalidKey)).toBeUndefined();
      expect(buildYouTubeWatchUrl(invalidKey)).toBeUndefined();
    }
  });
});
