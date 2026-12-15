# WASMOS

Portable WebAssembly OS and application SDK, with a Tauri desktop host. The Studio compiles AssemblyScript apps, brokers capabilities and routes requests through an app-published Service Fabric. The browser is a provider, not a dependency of the kernel.

## Start

Requires Node 22+ and npm. For the desktop, install Rust and [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. The experimental protocol engine additionally needs Go 1.26+.

```sh
npm ci
npm run build
npm test
npm run serve
```

Open **http://127.0.0.1:4173**. A clean desktop knows no application IDs. Choose **טעינת יישומי הבסיס מהריפו** for the complete official base, or **התקנת יישומים נוספים** to choose individual extras. Installed apps survive restart and can launch offline. For direct packet networking use `npm run desktop`; `npm run desktop:build` packages the native app. The desktop shells ship **only `dist/shell/`**, never the developer outputs in `build/apps/`. To build just the OS without any application files: `npm run build:shell`. The renderer is the target WebView, not a bundled copy of Chrome.

## What is here

| Area | Source / verification |
| --- | --- |
| Studio, SDK, desktop | host/, sdk/, src-tauri/; compiler and UI assets bundled locally |
| Official base and optional packages | [Installation and authoring](docs/packages.md) · [live catalog](packages/catalog.json) · [recovered sources](docs/inventory.md) |
| Browser TLS trust | trust/; pinned NSS data, a conservative set of TLS anchors and blocked intermediate public keys |
| Packet-owned WebTransport / WebRTC engine | [Transport profile and integration boundary](transport/README.md); `npm run transport:test` |

**Developer preview, not a production browser.** The desktop supports an opt-in same-origin WebTransport and direct WebRTC DataChannel profile. This is not full JSEP, media capture, NAT traversal or Chrome compatibility. See [security boundaries](SECURITY.md) and the [NSS trust delta](trust/DELTA.md).

### Build the packet-enabled desktop

Run `npm run transport:test` with Go 1.26+ before packaging the desktop. It copies the worker and reactor into `dist/shell/vendor/packets/`. Run `node tools/transport-chrome.mjs` and `npm run test:studio` with CHROME_PATH pointing to Chromium. The renderer test uses a local substitute for native IPC; the Windows runner separately tests native UDP and initial asset handling. Use `npm run desktop:build` to build the desktop. A plain web server has no native packet provider.

Before merging the catalog to main, or to publish a reproducible preview, set `WASMOS_CATALOG_REVISION` to a reviewed **full 40-character commit SHA** in this repository when building. Build the shell again after changing the pin. A pinned build will not follow newer packages until replaced. See [release procedure](docs/release.md).

## הפעלה בקצרה

אחרי `npm ci` ו־`npm run build:shell`, מריצים `npm run desktop`. בהתקנה חדשה לוחצים על **טעינת יישומי הבסיס מהריפו**, ואז על **Browser**. יישומים נוספים מותקנים רק לפי בחירה. לייבוא ידני למטרות פיתוח, `npm run build` מייצר בין היתר את `build/apps/browser.ts` עם ה־SDK העדכני.
