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

  it("resolves bind host, loopback detection, listen URLs, and default non-loopback rate limits", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import {
        DEFAULT_BIND_HOST,
        DEFAULT_NON_LOOPBACK_RATE_LIMIT,
        formatListenUrl,
        isLoopbackHost,
        parseBindHost,
        resolveLocalRateLimitConfig,
      } from "./server/tmdb-proxy-core.mjs";

      assert.equal(parseBindHost(undefined), DEFAULT_BIND_HOST);
      assert.equal(parseBindHost(null), DEFAULT_BIND_HOST);
      assert.equal(parseBindHost(""), DEFAULT_BIND_HOST);
      assert.equal(parseBindHost("   "), DEFAULT_BIND_HOST);
      assert.equal(parseBindHost(" 0.0.0.0 "), "0.0.0.0");

      for (const loopback of [
        "127.0.0.1",
        "127.0.0.2",
        "localhost",
        "LOCALHOST",
        "::1",
        "[::1]",
        "0:0:0:0:0:0:0:1",
        "::ffff:127.0.0.1",
      ]) {
        assert.equal(isLoopbackHost(loopback), true, \`expected \${loopback} to be loopback\`);
      }

      for (const nonLoopback of [
        "0.0.0.0",
        "::",
        "192.168.1.10",
        "10.0.0.5",
        "example.com",
        "127.0.0.1.evil.com",
        "",
      ]) {
        assert.equal(isLoopbackHost(nonLoopback), false, \`expected \${nonLoopback} to be non-loopback\`);
      }

      assert.equal(
        resolveLocalRateLimitConfig({
          bindHost: "127.0.0.1",
          rateLimitRps: undefined,
          rateLimitBurst: undefined,
        }),
        null,
      );

      for (const host of ["0.0.0.0", "::", "192.168.1.10"]) {
        assert.deepEqual(
          resolveLocalRateLimitConfig({
            bindHost: host,
            rateLimitRps: undefined,
            rateLimitBurst: undefined,
          }),
          DEFAULT_NON_LOOPBACK_RATE_LIMIT,
        );
      }

      assert.deepEqual(
        resolveLocalRateLimitConfig({
          bindHost: "0.0.0.0",
          rateLimitRps: "5",
          rateLimitBurst: "10",
        }),
        { refillRatePerSecond: 5, burstCapacity: 10 },
      );

      assert.deepEqual(
        resolveLocalRateLimitConfig({
          bindHost: "127.0.0.1",
          rateLimitRps: "5",
          rateLimitBurst: "10",
        }),
        { refillRatePerSecond: 5, burstCapacity: 10 },
      );

      assert.throws(() =>
        resolveLocalRateLimitConfig({
          bindHost: "127.0.0.1",
          rateLimitRps: "5",
          rateLimitBurst: undefined,
        }),
      );
      assert.throws(() =>
        resolveLocalRateLimitConfig({
          bindHost: "0.0.0.0",
          rateLimitRps: "0",
          rateLimitBurst: "10",
        }),
      );

      assert.equal(formatListenUrl("127.0.0.1", 3001), "http://127.0.0.1:3001");
      assert.equal(formatListenUrl("localhost", 3001), "http://localhost:3001");
      assert.equal(formatListenUrl("::1", 3001), "http://[::1]:3001");
      assert.equal(formatListenUrl("::", 3001), "http://[::]:3001");
    `);
  });

  it("binds 127.0.0.1 by default without rate limiting and enforces default 429 limits on non-loopback hosts", () => {
    runNodeEsm(`
      import assert from "node:assert/strict";
      import { createMoviesApiServer } from "./server/movies-api.mjs";
      import { API_CONTENT_SECURITY_POLICY } from "./server/tmdb-proxy-core.mjs";

      const listen = (server, port, host) =>
        new Promise((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, host, () => resolve(server.address()));
        });

      const close = (server) => new Promise((resolve) => server.close(() => resolve()));

      const stubFetch = async (url) => {
        const match = String(url).match(/\\/movie\\/(\\d+)/);
        const id = match ? Number(match[1]) : 1;
        return new Response(
          JSON.stringify({
            id,
            title: \`Movie \${id}\`,
            release_date: "2025-01-01",
            overview: "Test overview",
          }),
          { status: 200 },
        );
      };

      const silentLog = { info() {}, error() {}, log() {} };

      // 1. Default loopback bind: no rate limiter
      {
        const { server, port, bindHost, rateLimitConfig } = createMoviesApiServer({
          env: { PORT: "0", TMDB_API_TOKEN: "test-token" },
          fetchImpl: stubFetch,
          now: () => 1_000_000,
          log: silentLog,
        });
        assert.equal(bindHost, "127.0.0.1");
        assert.equal(rateLimitConfig, null);

        try {
          const address = await listen(server, port, bindHost);
          assert.equal(address.address, "127.0.0.1");

          for (let id = 1; id <= 45; id += 1) {
            const res = await fetch(\`http://127.0.0.1:\${address.port}/api/movies/\${id}\`);
            assert.equal(res.status, 200);
          }
        } finally {
          await close(server);
        }
      }

      // 2. Non-loopback bind: default burst 40, 41st returns 429 with Retry-After + parameters.retry_after
      {
        const { server, port, bindHost } = createMoviesApiServer({
          env: { HOST: "0.0.0.0", PORT: "0", TMDB_API_TOKEN: "test-token" },
          fetchImpl: stubFetch,
          now: () => 1_000_000,
          log: silentLog,
        });

        try {
          const address = await listen(server, port, bindHost);
          assert.equal(address.address, "0.0.0.0");

          for (let id = 1; id <= 40; id += 1) {
            const res = await fetch(\`http://127.0.0.1:\${address.port}/api/movies/\${id}\`);
            assert.equal(res.status, 200);
          }

          const limited = await fetch(\`http://127.0.0.1:\${address.port}/api/movies/41\`);
          assert.equal(limited.status, 429);
          assert.equal(limited.headers.get("content-security-policy"), API_CONTENT_SECURITY_POLICY);
          const body = await limited.json();
          assert.ok(body.parameters.retry_after >= 1);
          assert.equal(limited.headers.get("retry-after"), String(body.parameters.retry_after));
        } finally {
          await close(server);
        }
      }

      // 3. Non-loopback bind rate-limits /share/movie/:id too
      {
        const { server, port, bindHost } = createMoviesApiServer({
          env: {
            HOST: "0.0.0.0",
            PORT: "0",
            TMDB_API_TOKEN: "test-token",
            SHARE_APP_ORIGIN: "https://cinemaclub.expo.app",
          },
          fetchImpl: stubFetch,
          now: () => 1_000_000,
          log: silentLog,
        });

        try {
          const address = await listen(server, port, bindHost);
          for (let id = 1; id <= 40; id += 1) {
            const res = await fetch(\`http://127.0.0.1:\${address.port}/share/movie/\${id}\`);
            assert.equal(res.status, 200);
          }

          const limited = await fetch(\`http://127.0.0.1:\${address.port}/share/movie/41\`);
          assert.equal(limited.status, 429);
          const body = await limited.json();
          assert.ok(body.parameters.retry_after >= 1);
          assert.equal(limited.headers.get("retry-after"), String(body.parameters.retry_after));
        } finally {
          await close(server);
        }
      }

      // 4. Non-loopback bind respects explicit RATE_LIMIT_RPS and RATE_LIMIT_BURST overrides
      {
        const { server, port, bindHost } = createMoviesApiServer({
          env: {
            HOST: "0.0.0.0",
            PORT: "0",
            TMDB_API_TOKEN: "test-token",
            RATE_LIMIT_RPS: "1",
            RATE_LIMIT_BURST: "2",
          },
          fetchImpl: stubFetch,
          now: () => 1_000_000,
          log: silentLog,
        });

        try {
          const address = await listen(server, port, bindHost);
          for (let id = 1; id <= 2; id += 1) {
            const res = await fetch(\`http://127.0.0.1:\${address.port}/api/movies/\${id}\`);
            assert.equal(res.status, 200);
          }

          const limited = await fetch(\`http://127.0.0.1:\${address.port}/api/movies/3\`);
          assert.equal(limited.status, 429);
          const body = await limited.json();
          assert.ok(body.parameters.retry_after >= 1);
          assert.equal(limited.headers.get("retry-after"), String(body.parameters.retry_after));
        } finally {
          await close(server);
        }
      }
    `);
  });
});
