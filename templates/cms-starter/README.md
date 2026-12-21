# TomorrowOS CMS Starter

This starter runs a TomorrowOS CMS server with a small built-in control panel.
The entry point is `server.ts`.

## Start

```bash
npm install
npm run dev
```

### Optional CMS password

Set `CMS_PASSWORD` in `.env` (or host Secrets) to lock the admin UI:

```env
CMS_PASSWORD=your-strong-password
```

- **Optional:** leave unset → Control Panel stays open (dev mode).
- **Set later:** add the env var and restart the server.
- Sign in at `/login` when the password is enabled.

By default, the starter uses SQLite at `data/tomorrowos.db`. The database is
created by `tomorrowos init` and the server will also create missing tables on
startup.

## Firmware upgrade

Screens that support remote firmware upgrade show an **Upgrade firmware** button on their card in
the Control Panel. The panel asks the screen what it can do (`device.info.getCapabilities`) and
shows the button only when `device.firmware.update` is `supported: true`. Screens that cannot
upgrade (non-Tizen players, or a host or Runtime without firmware support) never show it. Today
that means Samsung Tizen screens with a TomorrowOS host that includes firmware update support and
Runtime 1.2.5 or newer.

The button calls `POST /device/<id>/firmware/upgrade`, which checks the screen and then sends the
platform's firmware command (`device.firmware.update` on Tizen) to it.

The CMS refuses to start an upgrade (and the panel shows why) when:

- the screen's platform has no firmware support in this CMS;
- its model is not listed in `firmware.json`;
- its current firmware cannot be read;
- its firmware line differs from the listed one (for example `S-PTMLWWC` vs `S-KSU2EWWC`);
- its firmware is the same as, or newer than, the listed version;
- the remote firmware address is not accessible.

The code is split in two files: `firmware.ts` is the same for every platform (routes, download,
address check, up-to-date rules) and `firmware-platforms.ts` holds one small adapter per platform
(how firmware names are read and compared, and the command parameters). Only the Tizen adapter
exists today. To support another platform, add its adapter there and a section with the same name
under `platforms` in `firmware.json`.

`firmware.json` is read on every request, so edits need no restart. It ships with an **example**
table (sample models and a placeholder address, explained in its `_readme` block). Replace it with
your own models and firmware files. The format is:

```json
{
  "platforms": {
    "tizen": {
      "baseDir": "./firmware",
      "urlBase": "https://firmware.example.com/firmware",
      "models": {
        "QM50C": {
          "file": "1220.4.bem",
          "version": "S-PTMLWWC-1220.4",
          "softwareId": "0"
        }
      }
    }
  }
}
```

- `version` uses the same format as the `firmware` value in `device.info.get`
  (on Tizen: family and number joined by a dash).
- `softwareId` (Tizen) defaults to `"0"`. Use the value Samsung gives you for that firmware.
- `urlBase` is a remote folder; the screen downloads `<urlBase>/<file>`. A model can set its own
  full `url` instead. The CMS checks that address with a HEAD request, reads the file size from it,
  and refuses to start the upgrade when the address is not accessible.
- Without `urlBase` or `url`, the CMS serves the file itself from `baseDir` at
  `GET /firmware/<file>` (Range supported). The screen must reach the CMS at a LAN address; set
  `FIRMWARE_BASE_URL` (for example `http://192.168.1.10:3000`) if the automatic address is wrong.

The screen downloads the firmware itself, so the address must be reachable and trusted by the
screen. Test with one screen first.

## Choose A Database

Use `.env` (or Replit Secrets) to select the database.

Default local SQLite:

```env
TOMORROWOS_STORE=sqlite
TOMORROWOS_DB_PATH=./data/tomorrowos.db
```

Supabase/Postgres:

```env
TOMORROWOS_STORE=supabase
SUPABASE_URL=postgresql://postgres:[PASSWORD]@[HOST]:5432/postgres
DATABASE_SSL=true
# DATABASE_URL=...   # optional fallback; on Replit prefer SUPABASE_URL
```

On Replit, follow the package root file **`REPLIT_SETUP.md`** for a guided Agent
setup (screen count → SQLite vs Supabase → Cloudinary vs Object Storage → brand).

Throwaway in-memory store for tests only:

```env
TOMORROWOS_STORE=memory
```

The default `server.ts` uses `createTomorrowOSStore()`, so changing `.env` is
enough when you use the SDK's built-in SQLite or Supabase/Postgres schema.

## Migrate Data

Move data from SQLite to Supabase:

```bash
npx tomorrowos migrate \
  --from sqlite \
  --from-sqlite ./data/tomorrowos.db \
  --to supabase \
  --to-database-url "$DATABASE_URL"
```

Move data from Supabase back to SQLite:

```bash
npx tomorrowos migrate \
  --from supabase \
  --from-database-url "$DATABASE_URL" \
  --to sqlite \
  --to-sqlite ./data/tomorrowos.db
```

The migration command copies TomorrowOS database records: pairing codes, device
registry records, paired devices, playlists, and device assignments. It does not
copy media files in `public/uploads` or object storage. Copy those separately.

## Create Your Own Store

Use a custom store when you want your own table names, column names, or database
backend. Implement `TomorrowOSStore`; implement `TomorrowOSMigratableStore` too
if you want your custom store to participate in migrations.

Reference the SDK's built-in implementations for production-grade examples:

- `@tomorrowos/sdk/dist/store/sqlite-store.js`
- `@tomorrowos/sdk/dist/store/postgres-store.js`

In TypeScript projects or when working from the SDK source, the matching source
files are `src/store/sqlite-store.ts` and `src/store/postgres-store.ts`.

Example skeleton:

```ts
import type {
  DevicePlaylistAssignment,
  DeviceRegistryEntry,
  DeviceRegistryRecord,
  PairedDeviceEntry,
  PairedDeviceRecord,
  PendingCodeEntry,
  PendingCodeRecord,
  StoredPlaylist,
  TomorrowOSMigratableStore
} from "@tomorrowos/sdk";

export class MyDatabaseStore implements TomorrowOSMigratableStore {
  constructor(private readonly connectionString: string) {}

  async setPendingCode(code: string, record: PendingCodeRecord): Promise<void> {
    // Write record.deviceId and record.createdAt into your schema.
  }

  async getPendingCode(code: string): Promise<PendingCodeRecord | undefined> {
    // Read from your schema and map it back to { deviceId, createdAt }.
    return undefined;
  }

  async deletePendingCode(code: string): Promise<void> {}

  async listPendingCodes(): Promise<PendingCodeEntry[]> {
    return [];
  }

  async getDeviceRegistry(deviceId: string): Promise<DeviceRegistryRecord | undefined> {
    return undefined;
  }

  async setDeviceRegistry(deviceId: string, record: DeviceRegistryRecord): Promise<void> {}

  async getDeviceRegistryByCode(
    code: string
  ): Promise<{ deviceId: string; record: DeviceRegistryRecord } | undefined> {
    return undefined;
  }

  async listDeviceRegistry(): Promise<DeviceRegistryEntry[]> {
    return [];
  }

  async setPairedDevice(deviceId: string, record: PairedDeviceRecord): Promise<void> {}

  async getPairedDevice(deviceId: string): Promise<PairedDeviceRecord | undefined> {
    return undefined;
  }

  async deletePairedDevice(deviceId: string): Promise<void> {}

  async listPairedDevices(): Promise<PairedDeviceEntry[]> {
    return [];
  }

  async listPlaylists(): Promise<StoredPlaylist[]> {
    return [];
  }

  async getPlaylist(id: string): Promise<StoredPlaylist | undefined> {
    return undefined;
  }

  async setPlaylist(record: StoredPlaylist): Promise<void> {}

  async isPlaylistNameTaken(name: string, excludeId?: string): Promise<boolean> {
    return false;
  }

  async getDeviceAssignments(deviceId: string): Promise<DevicePlaylistAssignment[]> {
    return [];
  }

  async setDeviceAssignments(
    deviceId: string,
    assignments: DevicePlaylistAssignment[]
  ): Promise<void> {}
}
```

## Use Your Store In server.ts

Replace the default store creation:

```ts
const store = createTomorrowOSStore({
  sqlitePath: join(__dirname, "data", "tomorrowos.db")
});
```

with your custom store:

```ts
import { TomorrowOS } from "@tomorrowos/sdk";
import { MyDatabaseStore } from "./stores/my-database-store.js";

const store = new MyDatabaseStore(process.env.DATABASE_URL!);
const tomorrowos = new TomorrowOS({ brand, store });
```

Your store class name and file path can be anything. TomorrowOS only requires
that the object passed as `store` implements the required store methods.
