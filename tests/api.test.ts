import { ChildProcess, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

const buildCleanServerEnv = (overrides: Record<string, string> = {}) => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TMDB_API_TOKEN: "dummy_token_for_tests",
    ...overrides,
  };
  if (!("HOST" in overrides)) {
    delete env.HOST;
  }
  if (!("RATE_LIMIT_RPS" in overrides)) {
    delete env.RATE_LIMIT_RPS;
  }
  if (!("RATE_LIMIT_BURST" in overrides)) {
    delete env.RATE_LIMIT_BURST;
  }
  return env;
};

describe("TMDB Proxy API Server (server/movies-api.mjs)", () => {
  let serverProcess: ChildProcess;
  let startupStdout = "";
  const PORT = 3099;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  beforeAll((done) => {
    const serverPath = path.resolve(__dirname, "../server/movies-api.mjs");
    serverProcess = spawn(process.execPath, [serverPath], {
      env: buildCleanServerEnv({ PORT: String(PORT) }),
      stdio: "pipe",
    });

    serverProcess.stdout?.on("data", (data) => {
      startupStdout += data.toString();
      if (startupStdout.includes(`Movies API listening on http://127.0.0.1:${PORT}`)) {
        done();
      }
    });

    serverProcess.stderr?.on("data", (data) => {
      console.error("Server stderr:", data.toString());
    });
  });

  afterAll((done) => {
    if (serverProcess) {
      serverProcess.on("close", () => done());
      serverProcess.kill();
    } else {
      done();
    }
  });

  const expectApiSecurityHeaders = (headers: Headers) => {
    expect(headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("content-security-policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
  };

  it("should respond 200 OK on GET /health", async () => {
    const res = await fetch(`${BASE_URL}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expectApiSecurityHeaders(res.headers);
    const body = await res.json();
    expect(body).toEqual({ status: "ok" });
  });

  it("should reject non-GET requests with 405", async () => {
    const res = await fetch(`${BASE_URL}/health`, { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expectApiSecurityHeaders(res.headers);
    const body = await res.json();
    expect(body).toEqual({ error: "Only GET requests are supported." });
  });

  it("should reject unsafe path traversal with 400", async () => {
    const res = await fetch(`${BASE_URL}/api/..%2f..%2fetc/passwd`);
    expect(res.status).toBe(400);
    expectApiSecurityHeaders(res.headers);
  });

  it("should reject invalid movie ID with 404", async () => {
    const res = await fetch(`${BASE_URL}/api/movies/invalid-id`);
    expect(res.status).toBe(404);
    expectApiSecurityHeaders(res.headers);
  });

  it("should reject unknown query parameters with 400", async () => {
    const res = await fetch(`${BASE_URL}/api/movies/now-playing?unknown_param=123`);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Unknown parameter");
  });

  it("should not reflect unknown query parameter names in error bodies", async () => {
    const res = await fetch(`${BASE_URL}/api/movies/now-playing?%3Cscript%3Ealert(1)%3C%2Fscript%3E=1`);
    expect(res.status).toBe(400);
    expectApiSecurityHeaders(res.headers);
    const text = await res.text();
    expect(text).not.toContain("<script>");
  });

  it("should return 400 for search query missing required query param", async () => {
    const res = await fetch(`${BASE_URL}/api/search/movies`);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("Missing required search query parameter");
  });

  it("should keep health checks available when local rate limiting is disabled", async () => {
    const responses = await Promise.all(
      Array.from({ length: 15 }, () => fetch(`${BASE_URL}/health`)),
    );

    expect(responses.every((response) => response.status === 200)).toBe(true);
  });

  it("should bind 127.0.0.1 by default and log the real bind address", () => {
    expect(startupStdout).toContain(`Movies API listening on http://127.0.0.1:${PORT}`);
  });

  it("should refuse connections on non-loopback interfaces when HOST is unset", async () => {
    const interfaces = os.networkInterfaces();
    const lanAddress = Object.values(interfaces)
      .flat()
      .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;

    if (!lanAddress) {
      return;
    }

    await expect(
      fetch(`http://${lanAddress}:${PORT}/health`, { signal: AbortSignal.timeout(1500) }),
    ).rejects.toThrow();
  });

  it("should log the bound address and respond 200 when HOST=0.0.0.0", async () => {
    const serverPath = path.resolve(__dirname, "../server/movies-api.mjs");
    const child = spawn(process.execPath, [serverPath], {
      env: buildCleanServerEnv({ HOST: "0.0.0.0", PORT: "0" }),
      stdio: "pipe",
    });

    try {
      const listenLine = await new Promise<string>((resolve, reject) => {
        let output = "";
        child.stdout?.on("data", (chunk) => {
          output += chunk.toString();
          const match = output.match(/Movies API listening on http:\/\/0\.0\.0\.0:(\d+)/);
          if (match) {
            resolve(match[0]);
          }
        });
        child.stderr?.on("data", (chunk) => {
          reject(new Error(`Server stderr: ${chunk.toString()}`));
        });
        child.on("exit", (code) => {
          reject(new Error(`Server exited early with code ${code}`));
        });
      });

      const portMatch = listenLine.match(/:(\d+)$/);
      expect(portMatch).not.toBeNull();
      const boundPort = portMatch![1];
      const res = await fetch(`http://127.0.0.1:${boundPort}/health`);
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => {
        if (child.killed || child.exitCode !== null) {
          resolve();
          return;
        }
        child.on("close", () => resolve());
        child.kill();
      });
    }
  });
});
