import { spawnSync } from "node:child_process";
import path from "node:path";

const repositoryRoot = path.resolve(__dirname, "..");

const runNodeEsm = (moduleSource: string) => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", moduleSource], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });

  if (result.status !== 0) {
    throw new Error(
      `Node ESM check failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
    );
  }
};

describe("Node TMDB dev proxy baseline security headers", () => {
  it("exports shared SECURITY_HEADERS and a hardened share-page CSP", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import {
        API_CONTENT_SECURITY_POLICY,
        SECURITY_HEADERS,
      } from "./server/tmdb-proxy-core.mjs";
      import {
        SECURITY_HEADERS as SHARE_SECURITY_HEADERS,
        SHARE_PAGE_CSP,
        SHARE_PAGE_HEADERS,
      } from "./server/share-page.mjs";

      assert.deepEqual(SECURITY_HEADERS, {
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Frame-Options": "DENY",
      });
      assert.equal(SHARE_SECURITY_HEADERS, SECURITY_HEADERS);
      assert.equal(API_CONTENT_SECURITY_POLICY, "default-src 'none'; frame-ancestors 'none'");
      assert.equal(
        SHARE_PAGE_CSP,
        "default-src 'none'; img-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      assert.deepEqual(SHARE_PAGE_HEADERS, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": SHARE_PAGE_CSP,
        ...SECURITY_HEADERS,
      });
    `);
  });

  it("sends security headers on 200 JSON (miss and cache hit), /health, and OPTIONS preflight without dropping CORS or caching", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import {
        API_CONTENT_SECURITY_POLICY,
        SUCCESS_CACHE_CONTROL,
        createTmdbProxy,
      } from "./server/tmdb-proxy-core.mjs";

      const assertSecurityHeaders = (headers) => {
        assert.equal(headers["Strict-Transport-Security"], "max-age=31536000; includeSubDomains");
        assert.equal(headers["X-Content-Type-Options"], "nosniff");
        assert.equal(headers["Referrer-Policy"], "no-referrer");
        assert.equal(headers["X-Frame-Options"], "DENY");
        assert.equal(headers["Content-Security-Policy"], API_CONTENT_SECURITY_POLICY);
      };

      const corsOrigin = "https://cinemaclub.expo.app";
      const proxy = createTmdbProxy({
        getToken: async () => "test-token",
        fetchImpl: async () =>
          new Response(JSON.stringify({ page: 1, results: [{ id: 550 }] }), { status: 200 }),
        corsAllowOrigin: corsOrigin,
        shareAppOrigin: corsOrigin,
        log: { info() {}, error() {}, log() {} },
        version: "3.1.0",
      });

      const health = await proxy({ method: "GET", pathname: "/health" });
      assert.equal(health.statusCode, 200);
      assertSecurityHeaders(health.headers);
      assert.equal(health.headers["Content-Type"], "application/json; charset=utf-8");
      assert.equal(health.headers["Access-Control-Allow-Origin"], corsOrigin);
      assert.equal(health.headers["Vary"], "Origin");

      const popularMiss = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        searchParams: new URLSearchParams({ page: "1", language: "en-US" }),
      });
      assert.equal(popularMiss.statusCode, 200);
      assertSecurityHeaders(popularMiss.headers);
      assert.equal(popularMiss.headers["Cache-Control"], SUCCESS_CACHE_CONTROL);
      assert.equal(popularMiss.headers["Access-Control-Allow-Origin"], corsOrigin);

      const popularHit = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        searchParams: new URLSearchParams({ page: "1", language: "en-US" }),
      });
      assert.equal(popularHit.statusCode, 200);
      assertSecurityHeaders(popularHit.headers);
      assert.equal(popularHit.headers["Cache-Control"], SUCCESS_CACHE_CONTROL);
      assert.equal(popularHit.headers["Access-Control-Allow-Origin"], corsOrigin);

      const preflight = await proxy({
        method: "OPTIONS",
        pathname: "/api/movies/popular",
      });
      assert.equal(preflight.statusCode, 204);
      assert.equal(preflight.body, "");
      assertSecurityHeaders(preflight.headers);
      assert.equal(preflight.headers["Access-Control-Allow-Origin"], corsOrigin);
      assert.equal(preflight.headers["Vary"], "Origin");
      assert.equal(preflight.headers["Access-Control-Allow-Methods"], "GET, OPTIONS");
      assert.equal(preflight.headers["Access-Control-Allow-Headers"], "Content-Type");
    `);
  });

  it("sends security headers on 4xx, 429, and 5xx JSON error responses", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import {
        API_CONTENT_SECURITY_POLICY,
        createTmdbProxy,
      } from "./server/tmdb-proxy-core.mjs";

      const assertSecurityHeaders = (headers) => {
        assert.equal(headers["Strict-Transport-Security"], "max-age=31536000; includeSubDomains");
        assert.equal(headers["X-Content-Type-Options"], "nosniff");
        assert.equal(headers["Referrer-Policy"], "no-referrer");
        assert.equal(headers["X-Frame-Options"], "DENY");
        assert.equal(headers["Content-Security-Policy"], API_CONTENT_SECURITY_POLICY);
      };

      const proxy = createTmdbProxy({
        getToken: async () => "test-token",
        fetchImpl: async () => {
          throw new Error("network down");
        },
        corsAllowOrigin: "https://cinemaclub.expo.app",
        rateLimitConfig: { refillRatePerSecond: 0.1, burstCapacity: 1 },
        log: { info() {}, error() {}, log() {} },
      });

      const badQuery = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        searchParams: new URLSearchParams({ unknown: "1" }),
      });
      assert.equal(badQuery.statusCode, 400);
      assertSecurityHeaders(badQuery.headers);

      const traversal = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        rawPathname: "/api/..%2f..%2fetc/passwd",
      });
      assert.equal(traversal.statusCode, 400);
      assertSecurityHeaders(traversal.headers);

      const badId = await proxy({
        method: "GET",
        pathname: "/api/movies/0123",
      });
      assert.equal(badId.statusCode, 400);
      assertSecurityHeaders(badId.headers);

      const notFound = await proxy({
        method: "GET",
        pathname: "/unknown",
      });
      assert.equal(notFound.statusCode, 404);
      assertSecurityHeaders(notFound.headers);
      assert.equal(notFound.headers["Access-Control-Allow-Origin"], undefined);

      const methodNotAllowed = await proxy({
        method: "POST",
        pathname: "/health",
      });
      assert.equal(methodNotAllowed.statusCode, 405);
      assertSecurityHeaders(methodNotAllowed.headers);

      const pitchUnavailable = await proxy({
        method: "GET",
        pathname: "/api/movies/550/pitch",
      });
      assert.equal(pitchUnavailable.statusCode, 503);
      assertSecurityHeaders(pitchUnavailable.headers);

      const upstreamError = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        clientKey: "client-a",
      });
      assert.equal(upstreamError.statusCode, 502);
      assertSecurityHeaders(upstreamError.headers);

      const rateLimited = await proxy({
        method: "GET",
        pathname: "/api/movies/popular",
        clientKey: "client-a",
      });
      assert.equal(rateLimited.statusCode, 429);
      assertSecurityHeaders(rateLimited.headers);
      assert.ok(rateLimited.headers["Retry-After"]);
    `);
  });

  it("sends security headers and hardened CSP on /share/movie/:id 200, 404, 502, and 503 responses", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import {
        API_CONTENT_SECURITY_POLICY,
        SUCCESS_CACHE_CONTROL,
        createTmdbProxy,
      } from "./server/tmdb-proxy-core.mjs";
      import { SHARE_PAGE_CSP } from "./server/share-page.mjs";

      const assertSecurityHeaders = (headers, expectedCsp) => {
        assert.equal(headers["Strict-Transport-Security"], "max-age=31536000; includeSubDomains");
        assert.equal(headers["X-Content-Type-Options"], "nosniff");
        assert.equal(headers["Referrer-Policy"], "no-referrer");
        assert.equal(headers["X-Frame-Options"], "DENY");
        assert.equal(headers["Content-Security-Policy"], expectedCsp);
      };

      const disabledShareProxy = createTmdbProxy({
        getToken: async () => "test-token",
        fetchImpl: async () => new Response("{}", { status: 200 }),
        shareAppOrigin: null,
        log: { info() {}, error() {}, log() {} },
      });

      const unavailableShare = await disabledShareProxy({
        method: "GET",
        pathname: "/share/movie/550",
      });
      assert.equal(unavailableShare.statusCode, 503);
      assertSecurityHeaders(unavailableShare.headers, API_CONTENT_SECURITY_POLICY);

      let nextStatus = 200;
      const shareProxy = createTmdbProxy({
        getToken: async () => "test-token",
        fetchImpl: async () => {
          if (nextStatus === 502) {
            throw new Error("upstream failed");
          }
          return new Response(
            JSON.stringify({
              id: 550,
              title: "Fight Club",
              release_date: "1999-10-15",
              overview: "An insomniac office worker forms an underground club.",
              backdrop_path: "/backdrop.jpg",
            }),
            { status: nextStatus },
          );
        },
        shareAppOrigin: "https://cinemaclub.expo.app",
        log: { info() {}, error() {}, log() {} },
      });

      const okShare = await shareProxy({
        method: "GET",
        pathname: "/share/movie/550",
        searchParams: new URLSearchParams({ lang: "en-US" }),
      });
      assert.equal(okShare.statusCode, 200);
      assert.equal(okShare.headers["Content-Type"], "text/html; charset=utf-8");
      assert.equal(okShare.headers["Cache-Control"], SUCCESS_CACHE_CONTROL);
      assertSecurityHeaders(okShare.headers, SHARE_PAGE_CSP);

      const cachedShare = await shareProxy({
        method: "GET",
        pathname: "/share/movie/550",
        searchParams: new URLSearchParams({ lang: "en-US" }),
      });
      assert.equal(cachedShare.statusCode, 200);
      assertSecurityHeaders(cachedShare.headers, SHARE_PAGE_CSP);

      nextStatus = 404;
      const missingShare = await shareProxy({
        method: "GET",
        pathname: "/share/movie/999999",
      });
      assert.equal(missingShare.statusCode, 404);
      assert.equal(missingShare.headers["Content-Type"], "text/html; charset=utf-8");
      assert.equal(missingShare.headers["Cache-Control"], undefined);
      assertSecurityHeaders(missingShare.headers, SHARE_PAGE_CSP);

      nextStatus = 502;
      const failedShare = await shareProxy({
        method: "GET",
        pathname: "/share/movie/888888",
      });
      assert.equal(failedShare.statusCode, 502);
      assert.equal(failedShare.headers["Content-Type"], "text/html; charset=utf-8");
      assert.equal(failedShare.headers["Cache-Control"], undefined);
      assertSecurityHeaders(failedShare.headers, SHARE_PAGE_CSP);
    `);
  });
});
