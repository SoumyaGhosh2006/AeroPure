import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const BACKEND_DIR = path.join(REPO_ROOT, "backend");
export const PYTHON_EXE = path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe");
export const HARNESS_SCRIPT = path.join(REPO_ROOT, "e2e", "fixtures", "backend_harness.py");

export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl, child, getLogs, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Backend exited early (code=${child.exitCode}):\n${getLogs()}`
      );
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) {
        return await res.json();
      }
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health:\n${getLogs()}`);
}

export async function startBackendServer({
  mode = 1,
  corsOrigins = ["http://localhost:5173", "http://127.0.0.1:5173"],
  envOverrides = {},
  seedStoreData = null,
  disableAiProviders = true,
} = {}) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let tempDir = null;
  let storePath = null;

  const baseEnv = {
    ...process.env,
    ENABLE_NOTIFICATION_SCHEDULER: "false",
    RATE_LIMIT_AUTH_PER_MIN: "200",
    CORS_ORIGINS: corsOrigins.join(","),
  };

  let args;
  let modeEnv;

  if (mode === 1) {
    args = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)];
    modeEnv = { ...baseEnv, ...envOverrides };
  } else if (mode === 2) {
    args = ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)];
    modeEnv = {
      ...baseEnv,
      FIREBASE_CREDENTIALS_JSON: "",
      FIREBASE_CREDENTIALS_PATH: "",
      ...envOverrides,
    };
  } else if (mode === 3) {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "aeropure-be-store-"));
    storePath = path.join(tempDir, "store.json");
    if (seedStoreData !== null) {
      await fs.writeFile(storePath, JSON.stringify(seedStoreData, null, 2), "utf-8");
    }
    args = [
      HARNESS_SCRIPT,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--store",
      storePath,
      "--backend-dir",
      BACKEND_DIR,
    ];
    modeEnv = {
      ...baseEnv,
      PYTHONPATH: BACKEND_DIR,
      ...(disableAiProviders ? { GROQ_API_KEY: "", GEMINI_API_KEY: "" } : {}),
      ...envOverrides,
    };
  } else {
    throw new Error(`Unsupported backend mode: ${mode}`);
  }

  const child = spawn(PYTHON_EXE, args, {
    cwd: BACKEND_DIR,
    env: modeEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const getLogs = () => `STDOUT:\n${stdout}\nSTDERR:\n${stderr}`;

  async function close() {
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 4000)),
      ]);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }

  try {
    const health = await waitForHealth(baseUrl, child, getLogs);
    return {
      url: baseUrl,
      port,
      mode,
      health,
      storePath,
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}
