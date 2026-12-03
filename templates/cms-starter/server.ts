/**
 * TomorrowOS CMS server — minimal starter.
 * Uses SQLite by default so pairings/playlists survive server restarts.
 *
 * Optional Control Panel lock: set CMS_PASSWORD in env / .env / host Secrets.
 * Device WebSocket + brand.json + /devices + /uploads stay reachable without it.
 */

import "dotenv/config";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { createTomorrowOSStore, TomorrowOS } from "@tomorrowos/sdk";
import { attachCmsAuth } from "./cms-auth.js";
import { attachFirmwareRoutes } from "./firmware.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const brand = JSON.parse(readFileSync(join(__dirname, "brand.json"), "utf8"));
const store = createTomorrowOSStore({
  // On Replit prefer SUPABASE_URL — DATABASE_URL is often a reserved Secret.
  databaseUrl: process.env.SUPABASE_URL || process.env.DATABASE_URL,
  sqlitePath: join(__dirname, "data", "tomorrowos.db")
});

const tomorrowos = new TomorrowOS({ brand, store });

const port = Number(process.env.PORT) || 3000;
const host = "0.0.0.0";

const server = tomorrowos.listen({
  port,
  host,
  staticRoot: join(__dirname, "public"),
  // Wrap `request` for optional CMS auth, then listen ourselves.
  autoListen: false
});

// Firmware routes sit inside the CMS auth wrapper (the upgrade button stays admin-only);
// GET /firmware/* is device-public in cms-auth.ts so the screen can download the file.
attachFirmwareRoutes(server, tomorrowos);
attachCmsAuth(server);

server.listen(port, host, () => {
  console.log(`[TomorrowOS] listening on http://${host}:${port}`);
});

tomorrowos.on("device.paired", (event) => {
  console.log(`[TomorrowOS] device paired: ${event.deviceId}`);
  void tomorrowos.pushLatestPolicyToDevice(event.deviceId).then((r) => {
    if (r.pushed) {
      console.log(`[TomorrowOS] pushed latest policy to ${event.deviceId} (paired)`);
    }
  }).catch((err) => {
    console.error(`[TomorrowOS] policy push on paired failed for ${event.deviceId}:`, err);
  });
});

tomorrowos.on("device.online", (event) => {
  console.log(`[TomorrowOS] device online: ${event.deviceId}`);
  void tomorrowos.pushLatestPolicyToDevice(event.deviceId).then((r) => {
    if (r.pushed) {
      console.log(`[TomorrowOS] pushed latest policy to ${event.deviceId}`);
    }
  }).catch((err) => {
    console.error(`[TomorrowOS] latest policy push failed for ${event.deviceId}:`, err);
  });
});

tomorrowos.on("device.offline", (event) => {
  console.log(
    `[TomorrowOS] device offline: ${event.deviceId} (lastSeen: ${event.lastSeen})`
  );
});

tomorrowos.on("command.verified", (event) => {
  console.log(
    `[TomorrowOS] command verified: ${event.commandId} (${event.method})`
  );
});

tomorrowos.on("command.failed", (event) => {
  console.error(
    `[TomorrowOS] command failed: ${event.commandId} (${event.method}) — ${event.error.message}`
  );
});

export default server;
