/**
 * Firmware platforms.
 *
 * firmware.ts handles everything that is the same on every platform: the routes, the firmware
 * download, the address check and the "already up to date" rules. What differs per platform lives
 * here: which devices count as that platform, how its firmware names are read and compared, and
 * the command and parameters sent to the screen.
 *
 * To support another platform:
 *   1. Add an adapter to FIRMWARE_PLATFORMS below.
 *   2. Add a section with the same id under "platforms" in firmware.json.
 *   3. Make the player on that platform report `device.firmware.update` as supported in
 *      device.info.getCapabilities. The Control Panel only shows "Upgrade firmware" for screens
 *      that do.
 */

export interface ParsedFirmware {
  /** Firmware line, for example S-PTMLWWC. Empty when the name is only a version number. */
  family: string;
  /** Numeric version parts, for example 1220.4 -> [1220, 4]. */
  parts: number[];
}

/** One row of a platform's firmware table in firmware.json. Extra keys are platform specific. */
export interface FirmwareModelEntry {
  file: string;
  version: string;
  /** Full download address for this model. Overrides the platform's urlBase. */
  url?: string;
  [option: string]: unknown;
}

export interface FirmwarePlatform {
  /** Key of this platform's section under "platforms" in firmware.json (lower case). */
  id: string;
  /** Name used in messages, for example "Tizen". */
  label: string;
  /** True when a platform or system string reported by the device belongs to this platform. */
  matches(platform: string): boolean;
  /** Reads a firmware name as the device reports it, or null when it cannot be read. */
  parseVersion(value: unknown): ParsedFirmware | null;
  /** Positive when a is newer than b, negative when older, 0 when equal. */
  compareVersions(a: ParsedFirmware, b: ParsedFirmware): number;
  /** CMS command sent to the screen to start the upgrade. */
  command: string;
  /** Parameters of that command. `totalBytes` is the size of the file the screen downloads. */
  buildParams(input: { entry: FirmwareModelEntry; url: string; totalBytes: number }): Record<string, unknown>;
}

/** Positive when a is newer than b, negative when older, 0 when equal. */
export function compareNumericParts(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Samsung Tizen: names such as "S-PTMLWWC-1220.4" (or "S-PTMLWWC 1220.4"), started with updateFirmware. */
const tizen: FirmwarePlatform = {
  id: "tizen",
  label: "Tizen",
  matches: (platform) => /tizen/i.test(platform),
  parseVersion(value) {
    const text = String(value ?? "").trim();
    if (!text) return null;
    const withFamily = /^(.*?)[\s-]+(\d+(?:\.\d+)*)$/.exec(text);
    const bare = /^(\d+(?:\.\d+)*)$/.exec(text);
    const family = withFamily ? withFamily[1] : "";
    const version = withFamily ? withFamily[2] : bare ? bare[1] : null;
    if (version === null) return null;
    return {
      family: family.trim().toUpperCase().replace(/[\s_]+/g, "-"),
      parts: version.split(".").map(Number)
    };
  },
  compareVersions: (a, b) => compareNumericParts(a.parts, b.parts),
  command: "device.firmware.update",
  buildParams: ({ entry, url, totalBytes }) => ({
    softwareId: String(entry.softwareId ?? "0"),
    fileName: entry.file,
    version: entry.version,
    url,
    totalBytes
  })
};

/** Platforms the CMS can upgrade. */
export const FIRMWARE_PLATFORMS: FirmwarePlatform[] = [tizen];
