import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { resolveShareAppOrigin } from "./share-page.mjs";
import {
  API_CONTENT_SECURITY_POLICY,
  SECURITY_HEADERS,
  createResponseCache,
  createTmdbProxy,
  formatListenUrl,
  parseBindHost,
  parseCorsAllowOrigin,
  resolveLocalRateLimitConfig,
} from "./tmdb-proxy-core.mjs";

export const SERVER_HEADERS_TIMEOUT_MS = 10_000;
export const SERVER_REQUEST_TIMEOUT_MS = 30_000;
export const SERVER_KEEP_ALIVE_TIMEOUT_MS = 5_000;
export const SERVER_MAX_HEADERS_COUNT = 64;

export const createMoviesApiServer = ({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  log = console,
} = {}) => {
  const port = Number.parseInt(env.PORT || "3001", 10);
  const bindHost = parseBindHost(env.HOST);
  const token = env.TMDB_API_TOKEN?.trim();

  if (!token) {
    throw new Error("TMDB_API_TOKEN is required. Add it to .env before starting the API.");
  }

  const corsAllowOrigin = parseCorsAllowOrigin(env.CORS_ALLOW_ORIGIN);
  const shareAppOrigin = resolveShareAppOrigin({
    shareAppOrigin: env.SHARE_APP_ORIGIN,
    corsAllowOrigin,
  });
  const rateLimitConfig = resolveLocalRateLimitConfig({
    bindHost,
    rateLimitRps: env.RATE_LIMIT_RPS,
    rateLimitBurst: env.RATE_LIMIT_BURST,
  });

  const proxy = createTmdbProxy({
    getToken: async () => token,
    fetchImpl,
    cache: createResponseCache({ now }),
    corsAllowOrigin,
    rateLimitConfig,
    shareAppOrigin,
    log,
    now,
  });

  let nextRequestId = 1;

  const server = createServer(async (request, response) => {
    if (!request.url || !request.url.startsWith("/")) {
      response.writeHead(400, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Security-Policy": API_CONTENT_SECURITY_POLICY,
        ...SECURITY_HEADERS,
      });
      response.end(JSON.stringify({ error: "Invalid request URL." }));
      return;
    }

    let requestUrl;
    try {
      requestUrl = new URL(request.url, "http://localhost");
    } catch {
      response.writeHead(400, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Security-Policy": API_CONTENT_SECURITY_POLICY,
        ...SECURITY_HEADERS,
      });
      response.end(JSON.stringify({ error: "Invalid request URL." }));
      return;
    }

    const rawPathname = request.url.split("?")[0].split("#")[0];
    const result = await proxy({
      method: request.method || "GET",
      pathname: requestUrl.pathname,
      rawPathname,
      searchParams: requestUrl.searchParams,
      headers: request.headers,
      requestId: `local-${nextRequestId}`,
      clientKey: request.socket.remoteAddress || "unknown",
    });
    nextRequestId += 1;

    response.writeHead(result.statusCode, result.headers);
    response.end(result.body);
  });

  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
  server.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;
  server.maxHeadersCount = SERVER_MAX_HEADERS_COUNT;

  return { server, port, bindHost, rateLimitConfig };
};

const isMainModule = () => {
  if (!process.argv[1]) {
    return false;
  }

  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
};

if (isMainModule()) {
  let apiServer;
  try {
    apiServer = createMoviesApiServer();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid TMDB proxy configuration.");
    process.exit(1);
  }

  const { server, port, bindHost } = apiServer;
  server.listen(port, bindHost, () => {
    const address = server.address();
    const boundHost = address && typeof address === "object" ? address.address : bindHost;
    const boundPort = address && typeof address === "object" ? address.port : port;
    console.log(`Movies API listening on ${formatListenUrl(boundHost, boundPort)}`);
  });
}
