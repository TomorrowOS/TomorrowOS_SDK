/**
 * Firmware upgrade for the CMS.
 *
 * - GET/HEAD /firmware/<file>            the screen downloads the firmware from here (Range supported)
 * - POST /device/<id>/firmware/upgrade   panel button: checks the screen, then sends the
 *                                        platform's firmware command (device.firmware.update on Tizen)
 *
 * This file is the same for every platform. What differs per platform (how firmware names are
 * read and compared, the command parameters) lives in firmware-platforms.ts.
 *
 * Which model gets which file lives in firmware.json, in one section per platform (read on every
 * request, no restart needed). Only files listed there can be downloaded from this CMS. With
 * "urlBase" (or a per-model "url") the screen downloads from that remote address instead
 * (e.g. CloudFront) and this CMS no longer has to serve the file. Before the upgrade starts the
 * CMS checks that address with a HEAD request and refuses to start when it is not accessible.
 */

import { createReadStream, readFileSync, statSync } from "fs";
import { networkInterfaces } from "os";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { IncomingMessage, Server, ServerResponse } from "http";
import type { TomorrowOS } from "@tomorrowos/sdk";
import { FIRMWARE_PLATFORMS, type FirmwareModelEntry, type FirmwarePlatform } from "./firmware-platforms.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_BASE_DIR = "./firmware";

/** One platform's section of firmware.json. */
interface PlatformTable {
  /** Folder on the CMS machine that holds the files. Used only when neither urlBase nor the model's url is set. */
  baseDir: string;
  /** Optional remote folder (e.g. a CloudFront URL); the screen downloads <urlBase>/<file>. Without it the CMS serves the file itself. */
  urlBase?: string;
  models: Record<string, FirmwareModelEntry>;
}

/** Platform id (for example "tizen") -> its table. */
type FirmwareConfig = Record<string, PlatformTable>;

function normalizeModel(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

function readTable(section: unknown): PlatformTable {
  const raw = (section && typeof section === "object" ? section : {}) as {
    baseDir?: unknown;
    urlBase?: unknown;
    models?: Record<string, FirmwareModelEntry>;
  };
  const models: Record<string, FirmwareModelEntry> = {};
  for (const [model, entry] of Object.entries(raw.models || {})) {
    models[normalizeModel(model)] = entry;
  }
  const baseDir = typeof raw.baseDir === "string" && raw.baseDir.trim() ? raw.baseDir : DEFAULT_BASE_DIR;
  const urlBase = typeof raw.urlBase === "string" && raw.urlBase.trim() ? raw.urlBase.trim() : undefined;
  return { baseDir, urlBase, models };
}

function loadConfig(): FirmwareConfig {
  const raw = JSON.parse(readFileSync(join(__dirname, "firmware.json"), "utf8")) as Record<string, unknown>;
  if (!raw.platforms || typeof raw.platforms !== "object" || Array.isArray(raw.platforms)) {
    throw new Error('firmware.json needs a "platforms" section, for example "platforms": { "tizen": { "baseDir": ..., "models": { ... } } }. See its _readme.');
  }
  const config: FirmwareConfig = {};
  for (const [id, section] of Object.entries(raw.platforms as Record<string, unknown>)) {
    if (id.startsWith("_")) continue;
    config[id.trim().toLowerCase()] = readTable(section);
  }
  return config;
}

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

/** Address the screen uses to reach this CMS: FIRMWARE_BASE_URL, else the LAN IPv4 of this machine. */
function publicBaseUrl(): string {
  const configured = String(process.env.FIRMWARE_BASE_URL || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const port = Number(process.env.PORT) || 3000;
  for (const addresses of Object.values(networkInterfaces())) {
    for (const addr of addresses || []) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      const [a, b] = addr.address.split(".").map(Number);
      const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
      if (isPrivate) return `http://${addr.address}:${port}`;
    }
  }
  throw new Error("No LAN address found. Set FIRMWARE_BASE_URL (for example http://192.168.1.10:3010).");
}

/** Path of a listed firmware file on this machine. File names should be unique across platforms. */
function configuredFile(config: FirmwareConfig, name: string): string | null {
  for (const table of Object.values(config)) {
    for (const entry of Object.values(table.models)) {
      if (entry.file === name) return join(table.baseDir, entry.file);
    }
  }
  return null;
}

function serveFile(req: IncomingMessage, res: ServerResponse, name: string): void {
  let path: string | null;
  try {
    path = configuredFile(loadConfig(), name);
  } catch (err) {
    sendJson(res, 500, { status: "failed", error: `Firmware config error: ${(err as Error).message}` });
    return;
  }
  if (!path) {
    sendJson(res, 404, { status: "failed", error: "Unknown firmware file" });
    return;
  }
  let size: number;
  let mtime: Date;
  try {
    const stat = statSync(path);
    size = stat.size;
    mtime = stat.mtime;
  } catch {
    sendJson(res, 404, { status: "failed", error: "Firmware file not found on the CMS machine" });
    return;
  }

  let start = 0;
  let end = size - 1;
  let status = 200;
  const rangeHeader = req.headers.range;
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || (match[1] === "" && match[2] === "")) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    if (match[1] === "") {
      start = Math.max(0, size - Number(match[2]));
    } else {
      start = Number(match[1]);
      if (match[2] !== "") end = Math.min(Number(match[2]), size - 1);
    }
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      res.end();
      return;
    }
    status = 206;
  }

  const headers: Record<string, string | number> = {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1,
    "Last-Modified": mtime.toUTCString(),
    "Cache-Control": "no-store"
  };
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  console.log(`[firmware] ${status === 206 ? "range" : "full"} download ${name} bytes ${start}-${end}`);
  const stream = createReadStream(path, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

type RemoteProbe =
  /** The address answered. `size` is its Content-Length, or null when the answer did not include one. */
  | { ok: true; size: number | null }
  /** The address did not answer with success; `reason` says why (for example ENOTFOUND or HTTP 404). */
  | { ok: false; reason: string };

/** Checks a remote firmware address with a HEAD request and reads its Content-Length. */
async function probeRemote(url: string): Promise<RemoteProbe> {
  try {
    const r = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return { ok: false, reason: `HTTP ${r.status}` };
    const n = Number(r.headers.get("content-length"));
    return { ok: true, size: Number.isFinite(n) && n > 0 ? n : null };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    const reason = e.name === "TimeoutError"
      ? "timed out after 10 seconds"
      : e.cause?.code || e.message || "request failed";
    return { ok: false, reason };
  }
}

/** "Tizen", "Tizen and BrightSign", "Tizen, BrightSign and Windows". */
function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The model key a table lists for any of the reported model names, or undefined. */
function findModelKey(table: PlatformTable | undefined, reported: string[]): string | undefined {
  if (!table) return undefined;
  return reported.map(normalizeModel).find((m) => table.models[m]);
}

async function upgradeDevice(res: ServerResponse, tomorrowos: TomorrowOS, deviceId: string): Promise<void> {
  let config: FirmwareConfig;
  try {
    config = loadConfig();
  } catch (err) {
    sendJson(res, 500, { status: "failed", error: `Firmware config error: ${(err as Error).message}` });
    return;
  }

  const device = tomorrowos.device(deviceId);
  let info;
  try {
    info = await device.sendCommand<{ model?: string; realModel?: string; firmware?: string; platform?: string }>("device.info.get", {});
  } catch (err) {
    sendJson(res, 404, { status: "failed", error: (err as Error).message || "Device not connected" });
    return;
  }
  if (info.status !== "success" || !info.data) {
    sendJson(res, 502, { status: "failed", error: info.error || "Could not read the device model" });
    return;
  }

  // `realModel` is only present on older Runtime builds that reported it separately.
  const reported = [info.data.model, info.data.realModel].filter((v): v is string => typeof v === "string" && !!v.trim());

  // 1. Which platform is this screen? The built-in player does not report `platform` in device.info.get,
  //    so the platform/system recorded at pairing time counts as well.
  let paired: { platform: string | null; system: string | null } | undefined;
  try {
    paired = (await tomorrowos.listDevices()).find((d) => d.deviceId === deviceId);
  } catch {
    paired = undefined;
  }
  const platformValues = [info.data.platform, paired?.platform, paired?.system]
    .filter((v): v is string => typeof v === "string" && !!v.trim());
  const supportedLabels = joinLabels(FIRMWARE_PLATFORMS.map((p) => p.label));

  let platform: FirmwarePlatform | undefined;
  if (platformValues.length > 0) {
    platform = FIRMWARE_PLATFORMS.find((p) => platformValues.some((v) => p.matches(v)));
    if (!platform) {
      sendJson(res, 400, {
        status: "failed",
        code: "UNSUPPORTED_PLATFORM",
        error: `Firmware upgrade is currently supported on ${supportedLabels} devices only.`,
        platform: platformValues[0]
      });
      return;
    }
  } else if (FIRMWARE_PLATFORMS.length === 1) {
    // The screen did not say what it is and only one platform exists: the model table decides.
    platform = FIRMWARE_PLATFORMS[0];
  } else {
    // Several platforms and no platform reported: accept only when exactly one table lists this model.
    const owners = FIRMWARE_PLATFORMS.filter((p) => findModelKey(config[p.id], reported));
    if (owners.length !== 1) {
      sendJson(res, 400, {
        status: "failed",
        code: "UNSUPPORTED_PLATFORM",
        error: `The device did not report its platform, so the firmware upgrade cannot be started. Supported platforms: ${supportedLabels}.`,
        model: reported[0] ?? null
      });
      return;
    }
    platform = owners[0];
  }

  // 2. The model must be in this platform's firmware table.
  const table = config[platform.id];
  const key = findModelKey(table, reported);
  if (!table || !key) {
    sendJson(res, 400, {
      status: "failed",
      code: "MODEL_NOT_SUPPORTED",
      error: `Remote firmware upgrade is not supported for this device yet. (Model: ${reported[0] ?? "unknown"})`,
      model: reported[0] ?? null,
      platform: platform.id,
      supportedModels: table ? Object.keys(table.models) : []
    });
    return;
  }
  const entry = table.models[key];

  // 3. The table version is the latest. The same version, or a newer one, is already current:
  //    tell the operator and do not start an upgrade.
  const currentFirmware = typeof info.data.firmware === "string" ? info.data.firmware.trim() : "";
  const current = platform.parseVersion(currentFirmware);
  const target = platform.parseVersion(entry.version);
  const deviceIsCurrentOrNewer = (): boolean =>
    !!(current && target && platform.compareVersions(current, target) >= 0);
  if (!current) {
    // Without a readable current firmware nothing can be compared, so never start an upgrade blindly.
    sendJson(res, 400, {
      status: "failed",
      code: "FIRMWARE_UNREADABLE",
      error: "Unable to read the device's current firmware version, so the firmware cannot be upgraded.",
      model: key,
      currentFirmware: currentFirmware || null,
      availableFirmware: entry.version
    });
    return;
  }
  if (target && current.family && target.family && current.family !== target.family) {
    // Version numbers of different firmware lines cannot be compared, and flashing the wrong line is risky.
    sendJson(res, 400, {
      status: "failed",
      code: "FIRMWARE_LINE_MISMATCH",
      error: `This device runs firmware "${currentFirmware}", which belongs to a different firmware line than "${entry.version}". The upgrade was not started.`,
      model: key,
      currentFirmware,
      availableFirmware: entry.version
    });
    return;
  }
  if (deviceIsCurrentOrNewer()) {
    sendJson(res, 400, {
      status: "failed",
      code: "FIRMWARE_UP_TO_DATE",
      error: `Your device is already on the latest firmware. Current: ${currentFirmware}. Available: ${entry.version}.`,
      model: key,
      currentFirmware,
      availableFirmware: entry.version
    });
    return;
  }

  // Download address: explicit entry.url, else <urlBase>/<file>, else this CMS's own /firmware/<file>.
  let url: string;
  const remote = !!(entry.url || table.urlBase);
  if (entry.url) {
    url = entry.url;
  } else if (table.urlBase) {
    url = `${table.urlBase.replace(/\/+$/, "")}/${encodeURIComponent(entry.file)}`;
  } else {
    try {
      url = `${publicBaseUrl()}/firmware/${encodeURIComponent(entry.file)}`;
    } catch (err) {
      sendJson(res, 500, { status: "failed", error: (err as Error).message });
      return;
    }
  }

  // The size must match what the screen downloads. A remote address must answer the HEAD request:
  // if it does not, the screen could not download from it either, so the upgrade is not started.
  let size: number | null = null;
  if (remote) {
    const probe = await probeRemote(url);
    if (!probe.ok) {
      sendJson(res, 502, {
        status: "failed",
        code: "FIRMWARE_URL_UNREACHABLE",
        error: `The remote firmware address is not accessible (${probe.reason}): ${url}. The upgrade was not started.`,
        model: key,
        url,
        reason: probe.reason
      });
      return;
    }
    size = probe.size;
  }
  // The remote answered without a size (or the CMS serves the file itself): use the local copy for the size.
  if (size === null) {
    try {
      size = statSync(join(table.baseDir, entry.file)).size;
    } catch {
      sendJson(res, 500, {
        status: "failed",
        error: remote
          ? `Could not determine the firmware size from ${url} or from ${join(table.baseDir, entry.file)}.`
          : `Firmware file not found: ${join(table.baseDir, entry.file)}`
      });
      return;
    }
  }

  const params = platform.buildParams({ entry, url, totalBytes: size });
  console.log(`[firmware] upgrade ${deviceId} (${platform.id} ${key}) -> ${entry.version} from ${url} (${size} bytes)`);

  try {
    const result = await device.sendCommand(platform.command, params);
    if (result.status === "failed") {
      sendJson(res, 500, { status: "failed", error: result.error || "Firmware update failed", model: key, platform: platform.id, params });
      return;
    }
    sendJson(res, 200, { status: result.status, data: result.data, model: key, platform: platform.id, params });
  } catch (err) {
    sendJson(res, 500, { status: "failed", error: (err as Error).message || "Firmware update failed", model: key, platform: platform.id, params });
  }
}

/** Handle firmware routes before the SDK sees the request; everything else passes through. */
export function attachFirmwareRoutes(server: Server, tomorrowos: TomorrowOS): void {
  const sdkListeners = server.listeners("request").slice() as Array<
    (req: IncomingMessage, res: ServerResponse) => void
  >;
  server.removeAllListeners("request");
  server.on("request", (req, res) => {
    const method = String(req.method || "GET").toUpperCase();
    const pathname = new URL(req.url || "/", "http://localhost").pathname;

    const fileMatch = /^\/firmware\/([^/]+)$/.exec(pathname);
    if (fileMatch && (method === "GET" || method === "HEAD")) {
      serveFile(req, res, decodeURIComponent(fileMatch[1]));
      return;
    }

    const upgradeMatch = /^\/device\/([^/]+)\/firmware\/upgrade$/.exec(pathname);
    if (upgradeMatch && method === "POST") {
      void upgradeDevice(res, tomorrowos, decodeURIComponent(upgradeMatch[1])).catch((err) => {
        console.error("[firmware] upgrade failed:", err);
        if (!res.headersSent) sendJson(res, 500, { status: "failed", error: "Internal server error" });
      });
      return;
    }

    for (const listener of sdkListeners) listener.call(server, req, res);
  });
}
