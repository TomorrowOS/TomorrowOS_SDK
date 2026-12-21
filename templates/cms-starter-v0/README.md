# TomorrowOS CMS Starter (Vercel / v0)

This starter is for **Vercel Publish** and **v0**. It follows
[Vercel Functions WebSockets](https://vercel.com/docs/functions/websockets):

- **`cms-app.ts`** — shared `TomorrowOS.listen` + `export const server`
- **`api/index.ts`** — Production Function: `export default server` (Fluid)
- **`server.ts`** — local / Preview: same server (`npm start`)
- **`cms-panel/`** — Control Panel static files (not `public/`)
- **`preview/`** — Next.js shell for v0 Preview only
- **`vercel.json`** — `fluid`, rewrites → `/api`, `maxDuration`

**Publish settings (critical):**
- **Output Directory** = empty / unset (never `public/`)
- **Build Command** = empty / skip (`"buildCommand": ""` in `vercel.json`) — a defined no-op `npm run build` forces Vercel static-build mode and requires `public/`
- If the build fails with `The Output Directory "public" is empty` (or public not found): clear Output Directory **and** set Build Command to empty — do **not** add filler files under `public/`

## Scaffold

```bash
npx @tomorrowos/sdk@latest init my-cms --hosting v0
```

## Local development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. Pairing uses `ws://localhost:3000/` (root path).

### Optional CMS password

Set `CMS_PASSWORD` in `.env` or Vercel/Replit Secrets to lock the admin UI. Leave unset for open admin. Sign in at `/login` when enabled.

### v0-style Preview

```bash
npm run dev:preview
```

Pair devices against the **Publish URL**, not Preview.

## Production acceptance

1. `GET /status` → JSON  
2. `GET /` → Control Panel  
3. WebSocket upgrade on `/` or `/api` → **101** (not 200 HTML)

TV endpoint: `https://YOUR.vercel.app/` (players also try `/api` on `*.vercel.app`).

## Replit / Railway

Use the default starter (unchanged Node listen, no `api/` Function):

```bash
npx @tomorrowos/sdk@latest init my-cms --hosting replit
```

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
- On Vercel the firmware files are not served by this app. Set `urlBase` (or a per-model `url`) to a
  remote address that hosts the files; the screen downloads from there and the CMS reads the file
  size with a HEAD request. If the address is not accessible, the CMS refuses to start the upgrade.
- `firmware.json` is bundled with the function (`includeFiles` in `vercel.json`), so redeploy after
  editing it.

The screen downloads the firmware itself, so the address must be reachable and trusted by the
screen. Test with one screen first.
