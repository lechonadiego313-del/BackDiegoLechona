import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseTemplate } from "./biometric-domain.js";

const script = fileURLToPath(new URL("./face-inference.py", import.meta.url));
let currentInference;
let enrollmentWaiting = false;

export async function extractTemplate(image, { presenceOnly = false, enrollment = false } = {}) {
  if (typeof image !== "string" || image.length > 220000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
    throw Object.assign(new Error("Captura JPEG inválida o demasiado grande."), { status: 400 });
  }
  if (currentInference || enrollmentWaiting) {
    if (!enrollment || enrollmentWaiting) {
      throw Object.assign(new Error("El lector está procesando otra captura. Espera unos segundos e intenta nuevamente."), { status: 503 });
    }
    enrollmentWaiting = true;
    try {
      await currentInference.catch(() => {});
    } finally {
      enrollmentWaiting = false;
    }
  }
  const job = new Promise((resolve, reject) => {
      const { PATH, SystemRoot, WINDIR, TEMP, TMP } = process.env;
      const env = Object.fromEntries(Object.entries({ PATH, SystemRoot, WINDIR, TEMP, TMP }).filter(([, value]) => value));
      const args = presenceOnly ? [script, "--presence"] : [script];
      const child = execFile(process.env.BIOMETRIC_PYTHON || "python3", args, {
        timeout: 12000, maxBuffer: 16384, env: { ...env, OPENCV_IO_MAX_IMAGE_PIXELS: "409600" },
      }, (error, stdout) => {
        if (error?.code === 3) {
          if (presenceOnly) return resolve(false);
          return reject(Object.assign(new Error("Acércate a la cámara y mira de frente."), { status: 400, code: "FACE_ABSENT" }));
        }
        if (error?.killed) return reject(Object.assign(new Error("El análisis facial superó el tiempo de espera. Intenta de nuevo con buena iluminación."), { status: 503 }));
        if (error?.code === "ENOENT") return reject(Object.assign(new Error("El ejecutable de Python configurado para el lector no está disponible."), { status: 503 }));
        if (error?.code === 2) return reject(Object.assign(new Error("Captura inválida. Debe verse un solo rostro, de frente y cerca."), { status: 400 }));
        if (!error) {
          if (presenceOnly && stdout.trim() === "true") return resolve(true);
          try {
            const vector = parseTemplate(JSON.parse(stdout));
            if (vector) return resolve(vector);
          } catch { /* Invalid model output. */ }
        }
        reject(Object.assign(new Error("El motor facial no está disponible."), { status: 503 }));
      });
      child.stdin.on("error", () => {});
      child.stdin.end(Buffer.from(image, "base64"));
  });
  currentInference = job;
  try {
    return await job;
  } finally {
    if (currentInference === job) currentInference = undefined;
  }
}

export function nearestTemplate(probe, candidates) {
  const ranked = candidates.map(({ vector, ...candidate }) => ({
    ...candidate, score: vector.reduce((sum, value, index) => sum + value * probe[index], 0),
  })).sort((a, b) => b.score - a.score);
  const [first, second] = ranked;
  if (!first || first.score < 0.5 || (second && first.score - second.score < 0.05)) return null;
  return first;
}

export const faceInference = { extractTemplate };
