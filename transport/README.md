# Packet engine (experimental)

The same Go protocol implementation builds natively and for **wasip1/wasm** (not GOOS=js and not WebView shims). quic-go and webtransport-go supply QUIC v1/TLS 1.3/HTTP/3, Extended CONNECT, streams and datagrams. Pion supplies ICE, DTLS, SRTP and SCTP. A bounded net.PacketConn accepts/drains packets for one explicitly authorized peer; no socket factory is passed to the renderer.

```sh
npm run transport:build   # dist/packet-engine.wasm; Go 1.26+
npm run transport:test    # native + WASI wire tests and two independent reactors
```

The wire tests negotiate a WebTransport session and echo a stream and datagram, reject an unrelated trust root, and exchange a WebRTC DataChannel message and an SRTP-carried Opus RTP packet. A separate test exchanges authenticated DataChannel messages between two independent dedicated workers using the actual browser-targeted WASI shim. The workers exchange only UDP payloads: no shared Go memory, JS PeerConnection or network access. These tests do not imply interoperability with all public endpoints.

The optional build now also produces `dist/packet-worker/`, and places a copy with the engine under `dist/shell/vendor/packets/`. From trusted application code import `PacketWorkerSession` from its `worker-session.mjs` and call `PacketWorkerSession.open(compiledModule, trustedConfig, {signal})`. The first command requires a normalized HTTPS origin and fixes the route. An unbound RTC offer port cannot send or receive until a one-time trusted peer command. Use `pump(receivedDatagrams, commands)` to receive `{packets,events}`; a second concurrent call is rejected instead of queuing unbounded data. Inputs are bounded to 64 datagrams and 16 commands per batch. Worker deadlines, tab/origin revocation via AbortSignal, and close terminate the reactor. The caller still authenticates the initiating document, authorizes and opens the UDP endpoint, routes only packets from that endpoint, and closes that endpoint on teardown. An origin string is not proof of authorization. The adapter is deliberately not exposed to page code.

**Reusable ABI:** instantiate per session, initialize WASI without socket capabilities, obtain memory through buffer/capacity; command takes a UTF-8 JSON length, feed takes one datagram length, step runs pending work, drain and event return lengths, and shutdown tears down the instance. The reference driver copies all data across the boundary. Steps and callbacks must run on a dedicated worker in a GUI. For accepted command/event names see cmd/packet-engine and interop.mjs. Signaling is out-of-band. Only the trusted caller may select the transport, peer, initiating origin and URL.

## Desktop page profile

The native origin partition receives a narrow adapter, never the UDP or worker API. It requests an application grant and a trusted shell confirmation. The host checks the registered document and opens a connected UDP socket. Navigation, cancellation, a worker deadline or a failed grant revokes the session. The shell permits four sessions per document, the native host sixteen in total.

- **WebTransport**: same HTTPS origin, public IPv4, streams in both directions including uni streams, datagrams up to 1000 bytes, bounded input and acknowledged writes. No certificate pin override, transport options, pooling or custom close codes. Cancellation releases both halves of a stream.
- **WebRTC**: reliable ordered text/binary DataChannels up to 48 KiB per message. One complete SDP negotiation, a single direct IPv4 host endpoint and explicit peer confirmation. No trickle ICE, STUN/TURN, renegotiation, camera/microphone, playout or arbitrary RTP on the page. Opus over SRTP is a protocol fixture, not a browser media API.
- **Testing**: `node tools/transport-chrome.mjs` drives two real workers via the page adapter with an in-memory carrier. The WebTransport wire test uses a local test authority, independently of the stream adapter tests. These do not simulate the wider Internet or certify interoperability with every browser.

On hosts without the native origin bridge, the opaque fallback has no packet capability. Missing engine assets or failed consent cause errors, not native protocol fallback.
