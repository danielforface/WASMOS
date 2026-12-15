package transport

import (
	"net"
	"net/netip"
	"testing"
)

func TestOfferCannotSendBeforePeerGrant(t *testing.T) {
	local := netip.MustParseAddrPort("192.0.2.20:4300")
	remote := netip.MustParseAddrPort("192.0.2.21:4301")
	p, err := NewOfferPort(local)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()
	to := net.UDPAddrFromAddrPort(remote)
	if p.Feed(remote, []byte{1}) != ErrPeer {
		t.Fatal("unbound inbound")
	}
	if _, err = p.WriteTo([]byte{1}, to); err != ErrPeer {
		t.Fatal("unbound outbound")
	}
	if p.BindPeer(remote) != nil || p.BindPeer(local) != ErrPeer {
		t.Fatal("peer grant not single use")
	}
	if p.Feed(remote, []byte{1}) != nil {
		t.Fatal("bound inbound")
	}
	if n, err := p.WriteTo([]byte{1}, to); err != nil || n != 1 {
		t.Fatal("bound outbound")
	}
}
