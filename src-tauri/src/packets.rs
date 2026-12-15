//! Connected datagrams only. The renderer has no socket IDs or command access.
use super::{bridge_key, stable_origin_label, AppState};
use serde::Serialize;
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::Arc,
    time::Duration,
};
use tauri::State;
use tokio::{
    net::{lookup_host, UdpSocket},
    sync::Mutex,
    time::timeout,
};

const MAX_PACKET: usize = 2048;
const MAX_PORTS: usize = 16;
pub type Ports = Mutex<HashMap<String, Arc<Port>>>;
pub struct Port {
    document: String,
    socket: UdpSocket,
    peer: Mutex<Option<SocketAddr>>,
}
#[derive(Serialize)]
pub struct Endpoints {
    local: String,
    remote: String,
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_link_local()
        || ip.is_loopback()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || a == 0
        || a >= 240
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && (b == 18 || b == 19))
        || (a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99))))
}
fn rtc_candidate(a: SocketAddrV4) -> bool {
    a.port() >= 1024 && (public_v4(*a.ip()) || a.ip().is_private())
}
fn key(doc: &str, id: u32) -> Result<String, String> {
    if id == 0 || !super::valid_bridge_component(doc, 160) {
        return Err("invalid packet lease".into());
    }
    Ok(format!("{doc}:{id}"))
}
async fn port(state: &AppState, doc: &str, id: u32) -> Result<Arc<Port>, String> {
    state
        .packets
        .lock()
        .await
        .get(&key(doc, id)?)
        .cloned()
        .ok_or_else(|| "expired packet lease".into())
}

#[tauri::command]
pub async fn packet_open(
    state: State<'_, AppState>,
    token: String,
    id: u32,
    origin: String,
    rtc: bool,
) -> Result<Endpoints, String> {
    let k = key(&token, id)?;
    let url = tauri::Url::parse(&origin).map_err(|_| "invalid origin")?;
    if url.scheme() != "https" || url.origin().ascii_serialization() != origin {
        return Err("expected HTTPS origin".into());
    }
    let document = bridge_key(&stable_origin_label(&origin), &token);
    if !state
        .renderer_documents
        .read()
        .await
        .get(&document)
        .is_some_and(|d| d.target_origin == origin)
    {
        return Err("unregistered document".into());
    }
    let name = url.host_str().ok_or("no host")?;
    let destination = url.port_or_known_default().ok_or("missing port")?;
    let addresses = timeout(Duration::from_secs(6), lookup_host((name, destination)))
        .await
        .map_err(|_| "resolution timed out")?
        .map_err(|e| e.to_string())?;
    let addr = addresses
        .into_iter()
        .find(|a| matches!(a,SocketAddr::V4(v) if public_v4(*v.ip())))
        .ok_or("public IPv4 route required")?;
    let route = UdpSocket::bind("0.0.0.0:0")
        .await
        .map_err(|e| e.to_string())?;
    // connect selects the route; it sends no datagrams. RTC waits for an
    // approved candidate on a fresh socket bound to that local interface.
    route.connect(addr).await.map_err(|e| e.to_string())?;
    let ip = route.local_addr().map_err(|e| e.to_string())?.ip();
    let socket = if rtc {
        UdpSocket::bind(SocketAddr::new(ip, 0))
            .await
            .map_err(|e| e.to_string())?
    } else {
        route
    };
    let local = socket.local_addr().map_err(|e| e.to_string())?.to_string();
    let docs = state.renderer_documents.read().await;
    if !docs.contains_key(&document) {
        return Err("document revoked".into());
    }
    let mut ports = state.packets.lock().await;
    if ports.len() >= MAX_PORTS
        || ports.contains_key(&k)
        || ports.values().filter(|p| p.document == document).count() >= 4
    {
        return Err("packet lease limit or duplicate".into());
    }
    let peer = if rtc { None } else { Some(addr) };
    ports.insert(
        k,
        Arc::new(Port {
            document,
            socket,
            peer: Mutex::new(peer),
        }),
    );
    Ok(Endpoints {
        local,
        remote: peer.map(|a| a.to_string()).unwrap_or_default(),
    })
}

#[tauri::command]
pub async fn packet_bind(
    state: State<'_, AppState>,
    token: String,
    id: u32,
    remote: String,
) -> Result<(), String> {
    let addr = remote
        .parse::<SocketAddrV4>()
        .map_err(|_| "numeric IPv4 peer required")?;
    if !rtc_candidate(addr) {
        return Err("invalid RTC peer".into());
    }
    let p = port(&state, &token, id).await?;
    let mut peer = p.peer.lock().await;
    if peer.is_some() {
        return Err("peer already bound".into());
    }
    p.socket.connect(addr).await.map_err(|e| e.to_string())?;
    *peer = Some(SocketAddr::V4(addr));
    Ok(())
}

#[tauri::command]
pub async fn packet_exchange(
    state: State<'_, AppState>,
    token: String,
    id: u32,
    packets: Vec<Vec<u8>>,
) -> Result<Vec<Vec<u8>>, String> {
    let p = port(&state, &token, id).await?;
    exchange(&p, packets).await
}

async fn exchange(p: &Port, packets: Vec<Vec<u8>>) -> Result<Vec<Vec<u8>>, String> {
    if packets.len() > 64 || packets.iter().any(|b| b.is_empty() || b.len() > MAX_PACKET) {
        return Err("invalid batch".into());
    }
    let peer = p.peer.lock().await.ok_or("no approved peer")?;
    let mut received = Vec::new();
    for b in packets {
        timeout(Duration::from_secs(2), p.socket.send(&b))
            .await
            .map_err(|_| "send timeout")?
            .map_err(|e| e.to_string())?;
    }
    let mut buf = [0u8; MAX_PACKET + 1];
    for _ in 0..64 {
        match p.socket.try_recv_from(&mut buf) {
            Ok((n, from)) if from == peer && n > 0 && n <= MAX_PACKET => {
                received.push(buf[..n].to_vec())
            }
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(received)
}

#[tauri::command]
pub async fn packet_close(
    state: State<'_, AppState>,
    token: String,
    id: u32,
) -> Result<(), String> {
    state.packets.lock().await.remove(&key(&token, id)?);
    Ok(())
}
pub async fn revoke(state: &AppState, doc: &str) {
    state.packets.lock().await.retain(|_, p| p.document != doc);
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn bounded_connected_exchange() {
        // A private test pair, never passed through the public peer selector.
        let a = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let b = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let target = b.local_addr().unwrap();
        b.connect(a.local_addr().unwrap()).await.unwrap();
        a.connect(target).await.unwrap();
        let p = Port {
            document: "fixture".into(),
            socket: a,
            peer: Mutex::new(None),
        };
        assert!(exchange(&p, vec![vec![1]]).await.is_err());
        *p.peer.lock().await = Some(target);
        assert!(exchange(&p, vec![vec![1]; 65]).await.is_err());
        assert!(exchange(&p, vec![vec![1; 2049]]).await.is_err());
        let check = async {
            exchange(&p, vec![vec![7, 8]]).await.unwrap();
            let mut buf = [0; 2];
            assert_eq!(b.recv(&mut buf).await.unwrap(), 2);
            assert_eq!(buf, [7, 8]);
            b.send(&[9]).await.unwrap();
            loop {
                p.socket.readable().await.unwrap();
                let batch = exchange(&p, vec![]).await.unwrap();
                if !batch.is_empty() {
                    assert_eq!(batch, vec![vec![9]]);
                    break;
                }
            }
        };
        timeout(Duration::from_secs(3), check).await.unwrap();
    }
    #[test]
    fn peer_rules() {
        for s in [
            "127.0.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
            "192.0.2.4",
            "100.64.0.1",
        ] {
            let ip = s.parse().unwrap();
            assert!(!public_v4(ip));
            assert!(!rtc_candidate(SocketAddrV4::new(ip, 4000)));
        }
        let lan = Ipv4Addr::new(192, 168, 1, 20);
        assert!(!public_v4(lan));
        assert!(rtc_candidate(SocketAddrV4::new(lan, 5020)));
        assert!(!rtc_candidate(SocketAddrV4::new(lan, 53)));
        assert!(public_v4(Ipv4Addr::new(1, 1, 1, 1)));
    }
}
