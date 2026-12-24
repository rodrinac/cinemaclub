import { expect, test, type Page } from "@playwright/test";
import { placeholderSvg } from "./fixtures/poster-placeholder";
import { tmdbStub } from "./fixtures/tmdb.stub";

type CspViolation = {
  blockedURI: string;
  violatedDirective: string;
  effectiveDirective: string;
};

const imageRoutes = [
  "**://image.tmdb.org/**",
  "**://www.themoviedb.org/assets/**",
  "**://www.google.com/**",
];

const BARE_CSP_STAR_SOURCE = /(?:^|[\s;])\*(?:[\s;]|$)/;

async function installCspViolationProbe(page: Page) {
  await page.addInitScript(() => {
    const target = window as Window & { __cspViolations?: CspViolation[] };
    target.__cspViolations = [];
    window.addEventListener("securitypolicyviolation", (event) => {
      target.__cspViolations?.push({
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
      });
    });
  });
}

async function readCspViolations(page: Page) {
  return page.evaluate(() => {
    const target = window as Window & { __cspViolations?: CspViolation[] };
    return target.__cspViolations ?? [];
  });
}

const buildScrollableNowPlayingList = () => {
  const baseMovies = tmdbStub.lists.nowPlaying.results;
  const results = Array.from({ length: 60 }, (_, index) => {
    const template = baseMovies[index % baseMovies.length];
    return {
      ...template,
      id: 9200 + index,
      title: `${template.title} ${index + 1}`,
      original_title: `${template.original_title} ${index + 1}`,
      overview: `${template.overview} (${index + 1})`,
    };
  });

  return {
    ...tmdbStub.lists.nowPlaying,
    results,
    total_results: results.length,
    total_pages: 1,
    page: 1,
  };
};

async function installStubRoutes(
  page: Page,
  requestPaths: string[] = [],
  requestUrls: string[] = [],
  options?: {
    nowPlayingList?: typeof tmdbStub.lists.nowPlaying;
    imageRequestUrls?: string[];
  },
) {
  const nowPlayingList = options?.nowPlayingList ?? tmdbStub.lists.nowPlaying;
  await page.route("**://*/api/**", async (route) => {
    const requestUrl = new URL(route.request().url());
    const pathname = requestUrl.pathname;

    requestPaths.push(pathname);
    requestUrls.push(requestUrl.toString());

    if (pathname.endsWith("/api/movies/top-rated")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(tmdbStub.lists.topRated),
      });
      return;
    }

    if (pathname.endsWith("/api/movies/upcoming") || pathname.endsWith("/api/movie/upcoming")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(tmdbStub.lists.upcoming),
      });
      return;
    }

    if (
      pathname.endsWith("/api/movies/now-playing") ||
      pathname.endsWith("/api/movie/now_playing")
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(nowPlayingList),
      });
      return;
    }

    if (pathname.endsWith("/api/genres") || pathname.endsWith("/api/genre/movie/list")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(tmdbStub.genres),
      });
      return;
    }

    if (pathname.endsWith("/api/search/movies") || pathname.endsWith("/api/search/movie")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(tmdbStub.search),
      });
      return;
    }

    const pitchMatch = pathname.match(/\/api\/movies\/(\d+)\/pitch$/);
    if (pitchMatch) {
      const id = Number.parseInt(pitchMatch[1], 10);

      await route.fulfill({
        status: tmdbStub.detailById[id] ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(
          tmdbStub.detailById[id]
            ? { id, pitch: "A stubbed spoiler-free pitch.", moods: ["date night", "big screen"] }
            : { error: "Movie not found." },
        ),
      });
      return;
    }

    const idMatch = pathname.match(/\/api\/(?:movies|movie)\/(\d+)$/);
    if (idMatch) {
      const id = Number.parseInt(idMatch[1], 10);
      const movie = tmdbStub.detailById[id];

      await route.fulfill({
        status: movie ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(movie ?? { error: "Not found" }),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ error: "Not found" }),
    });
  });

  await page.route("**://www.youtube-nocookie.com/embed/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: `
        <html>
          <body style=\"margin:0;background:#10111d;color:#f2f1fa;display:flex;align-items:center;justify-content:center;font-family:sans-serif;\">
            <div data-testid=\"stub-trailer-player\">Trailer Stub</div>
          </body>
        </html>`,
    });
  });

  for (const pattern of imageRoutes) {
    await page.route(pattern, async (route) => {
      options?.imageRequestUrls?.push(route.request().url());
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: placeholderSvg,
      });
    });
  }
}

test.describe("Web App Smoke Tests (stub)", () => {
  let apiRequestPaths: string[];
  let apiRequestUrls: string[];
  let imageRequestUrls: string[];

  test.beforeEach(async ({ page }) => {
    apiRequestPaths = [];
    apiRequestUrls = [];
    imageRequestUrls = [];
    await installStubRoutes(page, apiRequestPaths, apiRequestUrls, { imageRequestUrls });
  });

  test("exports a strict Content-Security-Policy and stays clean on main flows", async ({
    page,
  }) => {
    await installCspViolationProbe(page);

    await page.goto("/");
    const cspContent = await page
      .locator('meta[http-equiv="Content-Security-Policy"]')
      .getAttribute("content");

    expect(cspContent).toBeTruthy();
    expect(cspContent).toMatch(/default-src\s+'self'/);
    expect(cspContent).toMatch(/script-src\s+'self'(?:\s|;|$)/);
    expect(cspContent).not.toMatch(/'unsafe-eval'/);
    expect(cspContent).not.toMatch(BARE_CSP_STAR_SOURCE);
    expect(cspContent).toMatch(/img-src[^;]*https:\/\/image\.tmdb\.org/);
    expect(cspContent).toMatch(/frame-src\s+https:\/\/www\.youtube-nocookie\.com(?:\s*;|$)/);
    expect(cspContent).not.toMatch(/frame-src[^;]*https:\/\/www\.youtube\.com(?:\s|;|$)/);
    expect(cspContent).toMatch(/connect-src[^;]*https:\/\/\*\.workers\.dev/);

    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
    await expect(page.getByTestId("movie-poster-2001")).toBeVisible();
    const violations: CspViolation[] = [...(await readCspViolations(page))];

    await page.goto("/search");
    await expect(page.getByRole("heading", { name: "Search" })).toBeVisible();
    violations.push(...(await readCspViolations(page)));

    await page.goto("/saved");
    await expect(page.getByTestId("saved-empty-state")).toBeVisible();
    violations.push(...(await readCspViolations(page)));

    await page.goto("/movie/2001");
    await expect(page.getByTestId("movie-detail-title")).toBeVisible();
    await expect(page.getByTestId("movie-pitch-text")).toHaveText("A stubbed spoiler-free pitch.");
    await expect(page.getByTestId("play-trailer-button")).toBeVisible();
    await page.getByTestId("play-trailer-button").click();
    const trailerIframe = page.locator('iframe[title="Trailer"]');
    await expect(trailerIframe).toBeVisible();
    await expect(trailerIframe).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1&fs=1",
    );
    await expect(trailerIframe).toHaveAttribute(
      "referrerpolicy",
      "strict-origin-when-cross-origin",
    );
    await expect(trailerIframe).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin allow-presentation",
    );
    await expect(trailerIframe).toHaveAttribute("allowfullscreen", "");
    await expect(page.getByTestId("trailer-player-loading")).toHaveCount(0);
    violations.push(...(await readCspViolations(page)));

    expect(violations).toEqual([]);
  });

  test("renders discover page with movie cards", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
    await expect(page.locator('[data-testid^="movie-poster-"]')).toHaveCount(3);
    await expect(page.getByTestId("movie-poster-2001")).toBeVisible();
  });

  test("home movie list is scrollable on web", async ({ page }) => {
    const scrollableNowPlayingList = buildScrollableNowPlayingList();
    await page.unroute("**://*/api/**");
    await installStubRoutes(page, apiRequestPaths, apiRequestUrls, {
      nowPlayingList: scrollableNowPlayingList,
    });

    await page.goto("/");
    const movieList = page.getByTestId("home-movie-list");
    await expect(movieList).toBeVisible();
    await expect(page.getByTestId("movie-poster-9200")).toBeVisible();

    const beforeScrollMetrics = await movieList.evaluate((element) => {
      const containers = [element, ...Array.from(element.querySelectorAll("*"))] as HTMLElement[];
      const measurements = containers.map((container) => ({
        overflow: container.scrollHeight - container.clientHeight,
        scrollTop: container.scrollTop,
      }));

      return {
        maxOverflow: Math.max(...measurements.map((measurement) => measurement.overflow)),
        maxScrollTop: Math.max(...measurements.map((measurement) => measurement.scrollTop)),
      };
    });
    expect(beforeScrollMetrics.maxOverflow).toBeGreaterThan(0);
    expect(beforeScrollMetrics.maxScrollTop).toBe(0);

    await movieList.hover();
    await page.mouse.wheel(0, 1600);

    await expect
      .poll(async () =>
        movieList.evaluate((element) => {
          const containers = [
            element,
            ...Array.from(element.querySelectorAll("*")),
          ] as HTMLElement[];
          return Math.max(...containers.map((container) => container.scrollTop));
        }),
      )
      .toBeGreaterThan(0);
  });

  test("uses distinct category endpoints and datasets", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator('[data-testid^="movie-poster-"]')).toHaveCount(3);
    await expect(page.getByTestId("movie-poster-2001")).toBeVisible();
    await expect(page.getByTestId("movie-poster-1001")).toHaveCount(0);

    await page.getByTestId("home-tab-top-rated").click();
    await expect(page.getByTestId("movie-poster-1001")).toBeVisible();
    await expect(page.getByTestId("movie-poster-3001")).toHaveCount(0);

    await page.getByTestId("home-tab-upcoming").click();
    await expect(page.getByTestId("movie-poster-3001")).toBeVisible();
    await expect(page.getByTestId("movie-poster-2001")).toHaveCount(0);

    await expect
      .poll(() => apiRequestPaths.filter((path) => path.endsWith("/api/movies/top-rated")).length)
      .toBeGreaterThan(0);
    await expect
      .poll(() => apiRequestPaths.filter((path) => path.endsWith("/api/movies/now-playing")).length)
      .toBeGreaterThan(0);
    await expect
      .poll(() => apiRequestPaths.filter((path) => path.endsWith("/api/movies/upcoming")).length)
      .toBeGreaterThan(0);
  });

  test("updates URLs and supports deep links", async ({ page }) => {
    await page.goto("/search");
    await expect(page.getByRole("heading", { name: "Search" })).toBeVisible();
    await expect(page).toHaveURL(/\/search$/);

    await page.goto("/");
    await page.getByTestId("footer-search").click();
    await expect(page).toHaveURL(/\/search$/);

    await page.goto("/movie/1001");
    await expect(page.getByTestId("movie-detail-title")).toHaveText("Metro Pulse");
    await expect(page.getByTestId("play-trailer-button")).toHaveCount(0);
    await expect(page).toHaveURL(/\/movie\/1001$/);

    await page.goto("/");
    await page.getByTestId("movie-poster-2001").click();
    await expect(page).toHaveURL(/\/movie\/2001$/);
  });

  test("updates page titles on navigation", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Cinema Club");

    await page.getByTestId("footer-search").click();
    await expect(page).toHaveTitle("Cinema Club • Search");

    await page.goto("/filters");
    await expect(page).toHaveTitle("Cinema Club • Filters");

    await page.goto("/");
    await page.getByTestId("footer-settings").click();
    await expect(page).toHaveTitle("Cinema Club • Settings");

    await page.goto("/movie/1001");
    await expect(page.getByTestId("movie-detail-title")).toHaveText("Metro Pulse");
    await expect(page).toHaveTitle("Cinema Club • Metro Pulse");
  });

  test("hero band uses the backdrop at every width without refetching", async ({ page }) => {
    const heroUrl = "https://image.tmdb.org/t/p/w780/backdrop-2001.jpg";
    const countMovieDetailRequests = () =>
      apiRequestUrls.filter((requestUrl) => {
        const url = new URL(requestUrl);
        return url.pathname.endsWith("/api/movies/2001");
      }).length;

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/movie/2001");
    await expect(page.getByTestId("play-trailer-button")).toBeVisible();

    await expect.poll(() => countMovieDetailRequests()).toBe(1);
    await expect
      .poll(() => imageRequestUrls.filter((url) => url === heroUrl).length)
      .toBeGreaterThan(0);

    await page.setViewportSize({ width: 1024, height: 768 });

    await expect(page.getByTestId("movie-detail-poster")).toBeVisible();
    await expect.poll(() => countMovieDetailRequests()).toBe(1);
  });

  test("plays the trailer over the movie detail backdrop with loading state", async ({ page }) => {
    await page.goto("/");

    await page.locator('[data-testid^="movie-poster-"]').first().click();

    await expect(page.getByTestId("play-trailer-button")).toBeVisible();
    await page.getByTestId("play-trailer-button").click();

    const hero = page.getByTestId("movie-detail-hero");
    const player = page.getByTestId("trailer-inline-player");
    await expect(player).toBeVisible();
    await expect(page.getByTestId("trailer-player-close")).toBeFocused();
    await expect(page.getByTestId("trailer-player-loading")).toBeVisible();
    const trailerIframe = page.locator('iframe[title="Trailer"]');
    await expect(trailerIframe).toBeVisible();
    await expect(trailerIframe).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&playsinline=1&fs=1",
    );
    await expect(trailerIframe).toHaveAttribute(
      "referrerpolicy",
      "strict-origin-when-cross-origin",
    );
    await expect(trailerIframe).toHaveAttribute(
      "sandbox",
      "allow-scripts allow-same-origin allow-presentation",
    );
    await expect(trailerIframe).toHaveAttribute("allowfullscreen", "");
    await expect(page.getByTestId("trailer-player-loading")).toHaveCount(0);
    await expect
      .poll(async () => (await player.boundingBox())?.width)
      .toBe((await hero.boundingBox())?.width);
    await expect
      .poll(async () => (await player.boundingBox())?.height)
      .toBe((await hero.boundingBox())?.height);

    await page.getByTestId("trailer-player-close").click();
    await expect(player).toHaveCount(0);
    await expect(page.getByTestId("play-trailer-button")).toBeFocused();
  });

  test("shows a vote count when rated and an unrated state otherwise", async ({ page }) => {
    await page.goto("/movie/1001");
    const rated = page.getByTestId("movie-detail-rating");
    await expect(rated).toContainText("7.5");
    await expect(rated).toContainText("/10 TMDB");
    await expect(rated).toContainText("1.2K votes");
    await expect(rated).toHaveAccessibleName("Rated 7.5 out of 10 on TMDB, 1.2K votes");
    await expect(rated).not.toContainText("0.0");

    await page.goto("/movie/3003");
    const unrated = page.getByTestId("movie-detail-rating");
    await expect(page.getByTestId("movie-detail-title")).toHaveText("Glass Meridian");
    await expect(unrated).toHaveText("Not rated yet");
    await expect(unrated).toHaveAccessibleName("Not rated yet");
    await expect(page.getByText("0.0")).toHaveCount(0);

    await page.route("**://*/api/search/movies**", async (route) => {
      const movie = tmdbStub.detailById[3003];
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ page: 1, results: [movie], total_pages: 1, total_results: 1 }),
      });
    });
    await page.goto("/search");
    const searchInput = page.getByRole("textbox", { name: "Search movies" });
    await searchInput.fill("glass");
    await searchInput.press("Enter");
    await expect(page.getByTestId("movie-poster-3003")).toBeVisible();
    await expect(page.getByText("NR", { exact: true })).toBeVisible();
    await expect(page.getByText("0.0")).toHaveCount(0);
    await expect(page.getByRole("img", { name: "Not rated yet" })).toBeVisible();
  });

  test("shows the AI pitch on the movie detail page", async ({ page }) => {
    await page.goto("/");

    await page.locator('[data-testid^="movie-poster-"]').first().click();

    await expect(page.getByTestId("movie-pitch-text")).toHaveText("A stubbed spoiler-free pitch.");
    await expect(page.getByTestId("movie-pitch").getByText("date night")).toBeVisible();
  });

  test("marks the selected discover tab for assistive tech", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("tab", { name: "Now" })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "Top Rated" }).click();
    await expect(page.getByRole("tab", { name: "Top Rated" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("tab", { name: "Now" })).toHaveAttribute("aria-selected", "false");
  });

  test("labels poster and bookmark buttons with the movie title", async ({ page }) => {
    await page.goto("/");

    await expect(
      page.getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();
    await expect(
      page.getByRole("button", { name: "Remove Spider-Verse Echo from saved" }),
    ).toBeVisible();
  });

  test("lists saved movies on the Saved tab", async ({ page }) => {
    await page.goto("/saved");
    await expect(page.getByTestId("saved-empty-state")).toContainText("Save movies to watch later");
    await expect(page.getByTestId("saved-count")).toHaveCount(0);

    await page.goto("/");
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();
    await page.getByTestId("footer-saved").click();

    await expect(page).toHaveURL(/\/saved$/);
    await expect(page.getByTestId("saved-count")).toHaveText("1 movie saved");
    await expect(
      page
        .getByTestId("saved-movie-list")
        .getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toBeVisible();
  });

  test("updates the Saved tab immediately when a movie is unbookmarked there", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();
    await page.getByRole("button", { name: "Save Neon Orbit" }).click();
    await page.getByTestId("footer-saved").click();

    const savedList = page.getByTestId("saved-movie-list");
    await expect(page.getByTestId("saved-count")).toHaveText("2 movies saved");
    await expect(savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true })).toBeVisible();

    await savedList
      .getByRole("button", { name: "Remove Spider-Verse Echo from saved" })
      .click();

    await expect(page.getByTestId("saved-count")).toHaveText("1 movie saved");
    await expect(
      savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toHaveCount(0);
    await expect(savedList.getByRole("button", { name: "Neon Orbit", exact: true })).toBeVisible();
  });

  test("filters saved movies by title", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();
    await page.getByRole("button", { name: "Save Neon Orbit" }).click();
    await page.getByTestId("footer-saved").click();

    const savedList = page.getByTestId("saved-movie-list");
    await expect(savedList.getByRole("button", { name: "Neon Orbit", exact: true })).toBeVisible();

    await expect(page.getByTestId("saved-filter-clear")).toHaveCount(0);
    await page.getByTestId("saved-filter-input").fill("neon");
    await expect(savedList.getByRole("button", { name: "Neon Orbit", exact: true })).toBeVisible();
    await expect(savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("saved-count")).toHaveText("2 movies saved");

    await page.getByTestId("saved-filter-clear").click();
    await expect(page.getByTestId("saved-filter-input")).toHaveValue("");
    await expect(savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true })).toBeVisible();

    await page.getByTestId("saved-filter-input").fill("zzz");
    await expect(page.getByTestId("saved-filter-empty")).toBeVisible();

    await page.getByTestId("saved-filter-empty-clear").click();
    await expect(page.getByTestId("saved-filter-input")).toHaveValue("");
    await expect(savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true })).toBeVisible();
  });

  test("sorts saved movies and remembers the choice", async ({ page }) => {
    await page.goto("/saved");
    await expect(page.getByTestId("saved-sort-recent")).toHaveCount(0);

    await page.goto("/");
    await page.getByRole("button", { name: "Save Neon Orbit" }).click();
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();

    await page.getByTestId("footer-saved").click();

    const savedList = page.getByTestId("saved-movie-list");
    const posterLabels = () =>
      savedList.locator('[data-testid^="movie-poster-"]').evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("aria-label")),
      );

    await expect(savedList).toBeVisible();
    expect(await posterLabels()).toEqual(["Spider-Verse Echo", "Neon Orbit"]);

    await page.getByTestId("saved-sort-title").click();
    await expect(page.getByTestId("saved-sort-title")).toHaveAttribute("aria-checked", "true");
    await expect.poll(posterLabels).toEqual(["Neon Orbit", "Spider-Verse Echo"]);

    await page.reload();
    await expect(page.getByTestId("saved-sort-title")).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() =>
        page
          .getByTestId("saved-movie-list")
          .locator('[data-testid^="movie-poster-"]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))),
      )
      .toEqual(["Neon Orbit", "Spider-Verse Echo"]);

    await page.getByTestId("saved-sort-rating").click();
    await expect(page.getByTestId("saved-sort-rating")).toHaveAttribute("aria-checked", "true");
  });

  test("keeps a movie's bookmark in sync between detail and discover", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "Save Spider-Verse Echo" })).toBeVisible();

    await page.getByRole("button", { name: "Spider-Verse Echo", exact: true }).click();
    await page.getByTestId("movie-detail-bookmark-button").click();
    await expect(
      page.getByTestId("movie-detail-bookmark-button"),
    ).toHaveAttribute("aria-label", "Remove Spider-Verse Echo from saved");

    await page.getByTestId("movie-detail-back-button").click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("button", { name: "Remove Spider-Verse Echo from saved" }),
    ).toBeVisible();
  });

  test("keeps loaded saved movies visible when one bookmark fails", async ({ page }) => {
    const failingMoviePath = "/api/movies/2002";
    await page.route(`**://*${failingMoviePath}**`, async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (!pathname.endsWith(failingMoviePath)) {
        await route.fallback();
        return;
      }

      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "Upstream failure" }),
      });
    });

    await page.goto("/");
    await page.getByRole("button", { name: "Save Spider-Verse Echo" }).click();
    await page.getByRole("button", { name: "Save Neon Orbit" }).click();
    await page.getByTestId("footer-saved").click();

    const partialError = page.getByTestId("saved-partial-error");
    await expect(page).toHaveURL(/\/saved$/);
    await expect(page.getByTestId("saved-count")).toHaveText("2 movies saved");
    await expect(partialError.getByRole("alert")).toContainText("1 saved movie couldn't be loaded");
    await expect(partialError.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(
      page
        .getByTestId("saved-movie-list")
        .getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Neon Orbit", exact: true })).toHaveCount(0);
    await expect(page.getByText("Couldn't load your saved movies")).toHaveCount(0);

    await page.getByRole("tab", { name: "Discover" }).click();
    await expect(page.getByRole("button", { name: "Remove Neon Orbit from saved" })).toBeVisible();

    await page.unroute(`**://*${failingMoviePath}**`);
    await page.getByRole("tab", { name: "Saved" }).click();
    await partialError.getByRole("button", { name: "Retry" }).click();

    await expect(partialError).toHaveCount(0);
    const savedList = page.getByTestId("saved-movie-list");
    await expect(savedList.getByRole("button", { name: "Neon Orbit", exact: true })).toBeVisible();
    await expect(
      savedList.getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toBeVisible();
  });

  test("guides the user before searching and when nothing matches", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("footer-search").click();

    await expect(page.getByTestId("search-empty-state")).toContainText("Find a movie");
    await expect(page.getByTestId("search-retry-button")).toHaveCount(0);

    await page.route("**://*/api/search/movies**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ page: 1, results: [], total_pages: 1, total_results: 0 }),
      });
    });
    const searchInput = page.getByRole("textbox", { name: "Search movies" });
    await searchInput.fill("zzzz");
    await searchInput.press("Enter");

    await expect(page.getByTestId("search-empty-state")).toContainText('No movies match "zzzz"');
    await expect(page.getByTestId("search-retry-button")).toHaveCount(0);

    await page.unroute("**://*/api/search/movies**");
    await page.getByTestId("search-filters-button").click();
    await page.getByRole("checkbox", { name: "Include Sci-Fi" }).click();
    await page.getByRole("button", { name: "Go back" }).click();
    await searchInput.fill("spider");
    await searchInput.press("Enter");

    const filteredEmptyState = page.getByTestId("search-empty-state");
    await expect(filteredEmptyState).toContainText("Your genre filters hid all 1 results");
    await expect(
      filteredEmptyState.getByRole("button", { name: "Edit genre filters" }),
    ).toBeVisible();
    await expect(page.getByTestId("search-retry-button")).toHaveCount(0);
  });

  test("remembers recent searches and lets the user rerun or clear them", async ({ page }) => {
    await page.goto("/search");
    await expect(page.getByTestId("search-recent-searches")).toHaveCount(0);

    const searchInput = page.getByRole("textbox", { name: "Search movies" });
    await searchInput.fill("spider");
    await searchInput.press("Enter");
    await expect(page.locator('[data-testid^="movie-poster-"]').first()).toBeAttached();

    await page.getByTestId("search-clear-button").click();
    await expect(page.getByTestId("search-recent-searches")).toBeVisible();
    await expect(page.getByTestId("search-recent-chip-0")).toContainText("spider");

    // The list survives a reload, so it is really persisted.
    await page.reload();
    await expect(page.getByTestId("search-recent-chip-0")).toContainText("spider");

    await page.getByTestId("search-recent-chip-0").click();
    await expect(searchInput).toHaveValue("spider");
    await expect(page.locator('[data-testid^="movie-poster-"]').first()).toBeAttached();
    await expect(page.getByTestId("search-recent-searches")).toHaveCount(0);

    await page.getByTestId("search-clear-button").click();
    await page.getByTestId("search-recent-clear").click();
    await expect(page.getByTestId("search-recent-searches")).toHaveCount(0);

    await page.reload();
    await expect(page.getByTestId("search-recent-searches")).toHaveCount(0);
  });

  test("removes a single recent search without touching the others", async ({ page }) => {
    await page.goto("/search");
    const searchInput = page.getByRole("textbox", { name: "Search movies" });

    for (const term of ["spider", "dune"]) {
      await searchInput.fill(term);
      await searchInput.press("Enter");
      await expect(page.locator('[data-testid^="movie-poster-"]').first()).toBeAttached();
      await page.getByTestId("search-clear-button").click();
    }

    await expect(page.getByTestId("search-recent-chip-0")).toContainText("dune");
    await expect(page.getByTestId("search-recent-chip-1")).toContainText("spider");

    await page.getByRole("button", { name: "Remove dune from recent searches" }).click();

    // Only the removed term disappears, and the field keeps its current value.
    await expect(page.getByTestId("search-recent-searches")).toBeVisible();
    await expect(page.getByTestId("search-recent-chip-0")).toContainText("spider");
    await expect(page.getByTestId("search-recent-chip-1")).toHaveCount(0);
    await expect(searchInput).toHaveValue("");

    // The removal is persisted, not just hidden.
    await page.reload();
    await expect(page.getByTestId("search-recent-chip-0")).toContainText("spider");
    await expect(page.getByTestId("search-recent-chip-1")).toHaveCount(0);

    // Removing the last one hides the whole block.
    await page.getByRole("button", { name: "Remove spider from recent searches" }).click();
    await expect(page.getByTestId("search-recent-searches")).toHaveCount(0);
  });

  test("lets the user retry a failed search", async ({ page }) => {
    await page.goto("/search");
    await expect(page.getByTestId("search-empty-state")).toContainText("Find a movie");
    await expect(page.getByTestId("search-retry-button")).toHaveCount(0);

    await page.route("**/api/search/movies**", async (route) => {
      await route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "Bad gateway" }),
      });
    });

    const searchInput = page.getByRole("textbox", { name: "Search movies" });
    await searchInput.fill("spider");
    await searchInput.press("Enter");

    const emptyState = page.getByTestId("search-empty-state");
    await expect(emptyState).toContainText("Search isn't available right now");
    await expect(emptyState).toContainText("Check your connection and try again.");
    const retryButton = page.getByTestId("search-retry-button");
    await expect(retryButton).toBeVisible();
    await expect(retryButton).toHaveAccessibleName("Try again");

    await page.unroute("**/api/search/movies**");
    await page.route("**/api/search/movies**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(tmdbStub.search),
      });
    });

    await retryButton.click();

    await expect(
      page.getByRole("button", { name: "Spider-Verse Echo", exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("search-empty-state")).toHaveCount(0);
    await expect(page.getByText("Search isn't available right now")).toHaveCount(0);
    await expect(page.getByTestId("search-retry-button")).toHaveCount(0);
  });

  test("prevents discover pagination runaway when no next page exists", async ({ page }) => {
    await page.goto("/");

    await expect(page.locator('[data-testid^="movie-poster-"]')).toHaveCount(3);
    await expect
      .poll(() => apiRequestPaths.filter((path) => path.endsWith("/api/movies/now-playing")).length)
      .toBe(1);

    for (let index = 0; index < 5; index += 1) {
      await page.mouse.wheel(0, 4000);
    }

    await page.waitForTimeout(800);
    await expect
      .poll(() => apiRequestPaths.filter((path) => path.endsWith("/api/movies/now-playing")).length)
      .toBe(1);
  });

  test("does not fetch discover page 2 before user scroll", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('[data-testid^="movie-poster-"]')).toHaveCount(3);

    const countNowPlayingPageTwoRequests = () =>
      apiRequestUrls.filter((requestUrl) => {
        const url = new URL(requestUrl);
        const requestPage = url.searchParams.get("page") ?? "1";
        return url.pathname.endsWith("/api/movies/now-playing") && requestPage === "2";
      }).length;

    await expect.poll(countNowPlayingPageTwoRequests).toBe(0);
    await page.waitForTimeout(800);
    await expect.poll(countNowPlayingPageTwoRequests).toBe(0);
  });

  test("recovers the inline trailer player when iframe load stalls", async ({ page }) => {
    await page.unroute("**://www.youtube-nocookie.com/embed/**");
    await page.route("**://www.youtube-nocookie.com/embed/**", async (route) => {
      await new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 7000);
      });
      await route.abort("timedout");
    });

    await page.goto("/");
    await page.locator('[data-testid^="movie-poster-"]').first().click();
    await expect(page.getByTestId("play-trailer-button")).toBeVisible();

    await page.getByTestId("play-trailer-button").click();
    await expect(page.getByTestId("trailer-inline-player")).toBeVisible();
    await expect(page.getByTestId("trailer-player-loading")).toBeVisible();

    await expect(page.getByTestId("trailer-player-loading")).toHaveCount(0, { timeout: 7000 });
    await expect(page.getByTestId("trailer-player-error")).toBeVisible();
    await page.getByTestId("trailer-player-error-close").click();
    await expect(page.getByTestId("trailer-inline-player")).toHaveCount(0);

    await page.getByTestId("movie-detail-back-button").click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("home-tab-upcoming")).toBeVisible();
    await page.getByTestId("home-tab-upcoming").click();
    await expect(page.getByTestId("movie-poster-3001")).toBeVisible();
  });
});
