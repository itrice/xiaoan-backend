import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  ".."
);

const nativeFetch = globalThis.fetch.bind(globalThis);
const tenantSessionByOrigin = new Map();

export function rawFetch(input, init) {
  return nativeFetch(input, init);
}

function requestUrl(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input?.url || String(input);
}

function hasHeader(headers, name) {
  if (!headers) return false;
  if (headers instanceof Headers) return headers.has(name);
  if (Array.isArray(headers)) {
    return headers.some(
      ([key]) => String(key).toLowerCase() === name.toLowerCase()
    );
  }
  return Object.keys(headers).some(
    (key) => key.toLowerCase() === name.toLowerCase()
  );
}

if (!globalThis.__tenantFetchInstalled) {
  globalThis.__tenantFetchInstalled = true;
  globalThis.fetch = async (input, init = {}) => {
    const token = tenantSessionByOrigin.get(new URL(requestUrl(input)).origin);
    if (
      token &&
      !init.skipFamilySession &&
      !hasHeader(init.headers, "x-family-session") &&
      !hasHeader(init.headers, "x-platform-session") &&
      !new URL(requestUrl(input)).pathname.startsWith("/api/admin/")
    ) {
      const headers = new Headers(init.headers || {});
      headers.set("x-family-session", token);
      return nativeFetch(input, { ...init, headers });
    }
    return nativeFetch(input, init);
  };
}

export async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export function waitForServer(child, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let output = "";
    let errors = "";
    const timer = setTimeout(() => {
      reject(new Error(`服务启动超时：${errors || output}`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
      if (output.includes("已启动")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on("data", (chunk) => {
      errors += chunk.toString();
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`服务提前退出（${code}）：${errors || output}`));
    });
  });
}

export async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 3_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export async function jsonBody(response) {
  return response.json();
}

export async function startServer({
  prefix = "math-coach-http-",
  directory,
  env = {},
  timeoutMs = 10_000
} = {}) {
  const fixtureDirectory =
    directory || fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const databasePath = path.join(fixtureDirectory, "learning.sqlite");
  const attachmentsDirectory = path.join(fixtureDirectory, "attachments");
  const port = await freePort();
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: projectRoot,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      DB_PATH: databasePath,
      ATTACHMENTS_DIR: attachmentsDirectory,
      ...env,
      // 生产 ConfigMap 固定使用 Asia/Shanghai；测试服务保持同一自然日口径。
      TZ: env.TZ || "Asia/Shanghai"
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  try {
    await waitForServer(child, timeoutMs);
  } catch (error) {
    await stopServer(child);
    throw error;
  }

  const origin = new URL(`http://127.0.0.1:${port}`).origin;
  child.once("exit", () => tenantSessionByOrigin.delete(origin));
  try {
    const setup = await nativeFetch(`${origin}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        loginName: "test-default-parent",
        password: "test-default-pass-123"
      })
    });
    if (setup.ok) {
      const body = await setup.json();
      if (body?.token) tenantSessionByOrigin.set(origin, body.token);
    } else {
      const login = await nativeFetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          loginName: "test-default-parent",
          password: "test-default-pass-123"
        })
      });
      if (login.ok) {
        const body = await login.json();
        if (body?.token) tenantSessionByOrigin.set(origin, body.token);
      }
    }
  } catch {
    // 预置数据的用例可能已有家庭用户，此时由用例自己提供会话。
  }

  return {
    child,
    directory: fixtureDirectory,
    databasePath,
    attachmentsDirectory,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    tenantToken() {
      return tenantSessionByOrigin.get(origin) || null;
    },
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    logs() {
      return `${stdout}\n${stderr}`;
    }
  };
}
