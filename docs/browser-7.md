# Browser 7 • desktop rendering preview

Install the host and Browser together. Extract the complete Windows x64 folder, keep WebView2Loader.dll beside the executable, launch Studio and choose **טעינת יישומי הבסיס מהריפו** again. Close any running older browser before launching Browser 7. A previous host has no web_renderer_capabilities import. The static HTML preview alone does not implement the native bridge.

## Loading a page

* The app still handles navigation, DNS/TCP through the transport, TLS, HTTP/2, redirects, cookies and CORS. A positive renderer capability bit selects native demand loading in Tauri. This skips the duplicate AssemblyScript HTML/CSS/JS scanner and the old wait for preloaded resources.
* The host preserves script attributes, inline data, media descriptors, stylesheets and native module execution. It translates asset URLs into a document-specific path on the partition origin. Relative imports and cycles run in the engine. Stylesheet URLs use the actual response address.
* The loopback server accepts only registered documents and bounded same-origin subresource requests with an allowed Fetch destination. It never connects upstream. The application supplies the bytes via its existing event queue. Removal releases pending jobs. The browser applies a conservative cross-origin policy because these local assets are potentially readable.
* With the application chrome focused, use Ctrl+Shift+I for developer tools. Check native sheet and rule counts, viewport, failed resources and console. A 421 from the local path is a bridge rejection; a 502 can mean an upstream transport or CORS failure. Check the app console. Do not disable certificate checks.

## Validation and limits

Run npm run build, npm test and npm run test:studio. The last command includes tools/gateway-chrome.mjs (requires Chromium; set CHROME_PATH if needed). It compares a deterministic SSR fixture directly in Chromium and in the guest-driven renderer at 960 and 390 CSS px. It uses real browser parsing and application scheduling, a loopback fixture for the Tauri carrier and deterministic responses in place of upstream transport. It is not a live-site, React conformance or Windows GUI test.

A partition is not the public origin: location.origin and import.meta.url may expose synthetic addresses. External frames, third-party resources without CORS grants, arbitrary external module specifiers, direct worker network requests, media ranges, streaming responses and unrestricted browser APIs are not supported by this path. The host still has a separate compatibility fallback. Do not use this preview with sensitive sessions.
