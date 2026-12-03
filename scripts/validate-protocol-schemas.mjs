/**
 * Check T01.04 schemas against objects the CMS and runtime actually produce.
 * Policy data comes from PlaylistCatalog. Device info and capabilities follow
 * the runtime functions in platform-bridge.js and cms-commands.js. Those two
 * files run in the player, so this script rebuilds their return values here.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import {
  filterPolicyForScreen,
  MemoryStore,
  PlaylistCatalog,
  policyWithScreenReferences
} from "../dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const protocolDir = join(root, "protocol");

const ajv = new Ajv({ allErrors: true, strict: false });
const results = [];

function loadSchema(name) {
  return JSON.parse(readFileSync(join(protocolDir, name), "utf8"));
}

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const mark = ok ? "pass" : "FAIL";
  console.log(`${mark}  ${name}${detail ? `\n      ${detail}` : ""}`);
}

function errorsOf(validate) {
  return (validate.errors || [])
    .map((err) => `${err.instancePath || "/"} ${err.message}`)
    .join("; ");
}

function expectValid(name, validate, data) {
  const ok = validate(data);
  record(name, ok, ok ? "" : errorsOf(validate));
}

function expectInvalid(name, validate, data) {
  const ok = validate(data) === false;
  record(name, ok, ok ? "" : "schema accepted a value that should fail");
}

function deviceInfo(hostInfo, navigatorOnLine, hostThrew) {
  if (hostThrew) {
    return {
      platform: "browser",
      error: "host missing",
      runtimeVersion: "1.2.3",
      appId: "",
      appVersion: ""
    };
  }
  const info = hostInfo || {};
  return {
    uptimeSec: info.uptimeSec ?? null,
    online: navigatorOnLine !== false,
    deviceId: info.deviceId || null,
    model: info.realModel || info.model || null,
    firmware: info.firmware || null,
    serialNumber: info.serialNumber || null,
    platform: info.platform || "browser",
    runtimeVersion: "1.2.3",
    appId: "example",
    appVersion: "1.0.0"
  };
}

function capabilities(caps, guestNames) {
  const supported = (value) => ({ supported: !!value });
  const result = {
    capabilities: {
      "device.info.get": supported(true),
      "device.info.getCapabilities": supported(true),
      "device.power.reboot": supported(caps.reboot),
      "device.telemetry.captureScreen": supported(
        caps.captureScreen || guestNames.includes("device.telemetry.captureScreen")
      ),
      "device.display.setOnOffTimer": supported(caps.panelMute),
      "device.firmware.update": supported(/tizen/i.test(String(caps.platform || "")) && caps.firmwareUpdate),
      "device.content.setPolicy": supported(guestNames.includes("device.content.setPolicy")),
      "device.content.clear": supported(guestNames.includes("device.content.clear"))
    }
  };
  return result;
}

const policySchema = ajv.compile(loadSchema("policy.schema.json"));
const playlistScheduleSchema = ajv.compile(loadSchema("playlist-schedule.schema.json"));
const tagRuleSchema = ajv.compile(loadSchema("tag-rule.schema.json"));
const itemScheduleSchema = ajv.compile(loadSchema("item-schedule.schema.json"));
const deviceInfoSchema = ajv.compile(loadSchema("device-info.schema.json"));
const capabilitiesSchema = ajv.compile(loadSchema("capabilities.schema.json"));
const brandSchema = ajv.compile(loadSchema("brand.schema.json"));

const store = new MemoryStore();
const catalog = new PlaylistCatalog(store);
const saved = await catalog.savePlaylist({
  id: "lobby",
  name: "Lobby",
  schedule: {
    startDate: "2026-11-20",
    start: "09:00",
    endDate: "2026-11-20",
    end: "18:00"
  },
  items: [
    {
      url: "https://cdn.example.com/promo.jpg",
      type: "image",
      assetId: "asset-1",
      durationMs: 8000,
      tagRule: { match: "any", tags: ["lobby"] },
      schedule: {
        startTime: "11:00",
        endTime: "14:00",
        days: [true, true, true, true, true, false, false]
      }
    },
    {
      url: "https://cdn.example.com/always.jpg",
      type: "image",
      durationMs: 10000
    }
  ]
});

const tagged = saved.items[0];
expectValid("stored tag rule", tagRuleSchema, tagged.tagRule);
expectValid("stored item schedule", itemScheduleSchema, tagged.schedule);
expectValid("stored playlist schedule", playlistScheduleSchema, saved.schedule);

const snapshot = await catalog.publishPlaylistsToDevice("SN123456", [saved.id]);
const latest = await catalog.buildPolicyForDevice("SN123456", { useLatest: true });
const when = new Date(2026, 10, 16, 12, 0, 0);
const wireSnapshot = policyWithScreenReferences(
  filterPolicyForScreen(snapshot.policy, ["lobby"], when),
  { storeName: "example" }
);
const wireLatest = policyWithScreenReferences(
  filterPolicyForScreen(latest.policy, ["lobby"], when),
  {}
);

expectValid("wire policy syncMode snapshot", policySchema, wireSnapshot);
expectValid("wire policy syncMode latest", policySchema, wireLatest);

const wireItems = wireSnapshot.playlists.flatMap((playlist) => playlist.items);
const stripped = wireItems.every((item) => item.tagRule === undefined && item.schedule === undefined);
record(
  "wire items omit tagRule and item schedule",
  stripped && wireItems.length === 2,
  stripped ? "" : "filter left tagRule or schedule on a wire item, or dropped an item"
);

expectInvalid("wire policy rejects syncMode other", policySchema, {
  ...wireSnapshot,
  syncMode: "other"
});

const shortItem = structuredClone(wireSnapshot);
shortItem.playlists[0].items[0].durationMs = 999;
expectInvalid("wire policy rejects durationMs below 1000", policySchema, shortItem);

expectValid(
  "device info from host",
  deviceInfoSchema,
  deviceInfo(
    {
      uptimeSec: 42,
      deviceId: "SN123456",
      model: "QM43C",
      firmware: "1080",
      serialNumber: "SN123456",
      platform: "tizen"
    },
    true,
    false
  )
);
expectValid("device info when host throws", deviceInfoSchema, deviceInfo(null, true, true));

expectValid(
  "capabilities from runtime",
  capabilitiesSchema,
  capabilities(
    { reboot: true, captureScreen: false, panelMute: true },
    ["device.content.setPolicy", "device.content.clear"]
  )
);

const brandExample = JSON.parse(readFileSync(join(root, "brand.example.json"), "utf8"));
expectValid("brand.example.json", brandSchema, brandExample);

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
