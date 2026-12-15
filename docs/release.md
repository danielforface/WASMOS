# Native and developer assets

Windows x64 preview from a **clean** reviewed checkout. Requires Node 22+, Go 1.26+, Rust with the selected Windows target, appropriate Windows C/C++ linker tools and a local Chromium installation. The example uses PowerShell with the MSVC target and a repository commit already reachable on GitHub. The build must not be run from a dirty tree. The pin is immutable even before a merge to main.

```powershell
$env:WASMOS_RUST_TARGET = 'x86_64-pc-windows-msvc'
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm ci
npm run build
npm test
npm run test:studio
npm run transport:test
node tools/transport-chrome.mjs
```

Run `npm test` and `npm run test:studio` before pinning as the unit tests check the default main resolver. For a pinned end-to-end check use `npm run test:studio` with the same revision. For a cross-compile use the GNU Windows Rust target plus MinGW-w64 and set WASMOS_RUST_TARGET accordingly; run the native tests on Windows. The executable must include the final, pinned shell **after** building the packet guest.

```powershell
$env:WASMOS_CATALOG_REVISION = (git rev-parse HEAD)
npm run build:shell
npm run test:studio
cargo test --locked --manifest-path src-tauri/Cargo.toml --target $env:WASMOS_RUST_TARGET
cargo build --locked --manifest-path src-tauri/Cargo.toml --target $env:WASMOS_RUST_TARGET --release --features custom-protocol
node tools/release.mjs
```

The release tool verifies the catalog, PE architecture, embedded shell revision in the build input and reactor digest, then stages two directories under `dist/delivery/<12-character-commit>/`. It does not sign, publish, or overwrite an existing directory. Zip each directory **with its contents**. For example, from the staging directory: `Compress-Archive -Path WASMOS-Windows-x64 -DestinationPath WASMOS-Windows-x64.zip`. Check SHA256SUMS.txt after extraction.

- **WASMOS-Windows-x64**: portable Tauri host, loadable DLL and notices. Requires Edge WebView2 Runtime. Do not bypass a security warning. The OS starts empty and the first install requires access to the official raw GitHub repository. Existing users must click the base installer again for updated applications.
- **WASMOS-Developer-Kit**: static web shell, standalone compiler-ready .ts files with injected SDK, compiled modules, the exact catalog payloads and trust profile. From the kit directory: `node tools/serve.mjs`. No npm install required. The shell does not auto-load nearby packages. For native sockets use the desktop host. The complete editable source, tests, standalone project recipes and lockfiles are in GitHub.
- No user profiles, credentials, connectomes, external models or personal media. These are preview assets, not a signed installer or a production browsing guarantee.
