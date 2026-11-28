import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const FRONTEND_DIR = path.join(REPO_ROOT, "frontend");

const DEFAULT_CONFIGURED_ENV = {
  VITE_API_BASE_URL: "http://127.0.0.1:8000",
  VITE_FIREBASE_API_KEY: "AIzaSyE2EAeropureSyntheticKey00000000",
  VITE_FIREBASE_AUTH_DOMAIN: "aeropure-e2e.firebaseapp.com",
  VITE_FIREBASE_PROJECT_ID: "aeropure-e2e",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "123456789012",
  VITE_FIREBASE_APP_ID: "1:123456789012:web:aeropuree2e001",
  VITE_FIREBASE_VAPID_KEY: "",
};

const MISSING_ALL_ENV = {
  VITE_API_BASE_URL: "http://127.0.0.1:8000",
  VITE_FIREBASE_API_KEY: "",
  VITE_FIREBASE_AUTH_DOMAIN: "",
  VITE_FIREBASE_PROJECT_ID: "",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "",
  VITE_FIREBASE_APP_ID: "",
  VITE_FIREBASE_VAPID_KEY: "",
};

export function getVariantEnv(variant = "configured", apiBaseUrl = "http://127.0.0.1:8000") {
  switch (variant) {
    case "configured":
      return { ...DEFAULT_CONFIGURED_ENV, VITE_API_BASE_URL: apiBaseUrl };
    case "missing-all":
    case "missing-firebase-config":
      return { ...MISSING_ALL_ENV, VITE_API_BASE_URL: apiBaseUrl };
    case "missing-apiKey":
      return { ...DEFAULT_CONFIGURED_ENV, VITE_API_BASE_URL: apiBaseUrl, VITE_FIREBASE_API_KEY: "" };
    case "missing-appId":
      return { ...DEFAULT_CONFIGURED_ENV, VITE_API_BASE_URL: apiBaseUrl, VITE_FIREBASE_APP_ID: "" };
    default:
      throw new Error(`Unknown frontend build variant: ${variant}`);
  }
}

export async function buildFrontendVariant({
  variant = "configured",
  apiBaseUrl = "http://127.0.0.1:8000",
  envOverrides = {},
} = {}) {
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), `aeropure-dist-${variant}-`));
  const viteBin = path.join(FRONTEND_DIR, "node_modules", "vite", "bin", "vite.js");
  const buildEnv = {
    ...process.env,
    ...getVariantEnv(variant, apiBaseUrl),
    ...envOverrides,
  };

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [viteBin, "build", "--outDir", outDir, "--emptyOutDir"],
        {
          cwd: FRONTEND_DIR,
          env: buildEnv,
          stdio: ["ignore", "pipe", "pipe"],
        }
      );

      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });
      child.on("error", reject);
      child.on("exit", (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            new Error(
              `Vite build failed (variant=${variant}, exit=${code}):\n${stdout}\n${stderr}`
            )
          );
        }
      });
    });

    return {
      outDir,
      cleanup: async () => {
        await fs.rm(outDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    await fs.rm(outDir, { recursive: true, force: true });
    throw err;
  }
}
