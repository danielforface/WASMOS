package trust

import (
	"crypto/sha256"
	"crypto/x509"
	"testing"
	"time"
)

func TestTLSProfile(t *testing.T) {
	pool, denied, err := Profile()
	if err != nil || len(pool.Subjects()) != 113 || len(denied) != 24 {
		t.Fatal("wrong trust profile", err)
	}
}
func TestIssuanceAndCrossSign(t *testing.T) {
	limit := time.Date(2026, 9, 14, 23, 59, 59, 0, time.UTC)
	leaf := &x509.Certificate{NotBefore: limit}
	ca := &x509.Certificate{RawSubjectPublicKeyInfo: []byte("cross-signed")}
	key := sha256.Sum256(ca.RawSubjectPublicKeyInfo)
	cuts := map[[32]byte]int64{key: limit.UnixMilli()}
	path := []*x509.Certificate{leaf, ca}
	if checkChain(path, 0, cuts, nil) != nil {
		t.Fatal("cutoff is inclusive")
	}
	leaf.NotBefore = limit.Add(time.Second)
	if checkChain(path, limit.UnixMilli(), nil, nil) == nil || checkChain(path, 0, cuts, nil) == nil {
		t.Fatal("late issuance accepted")
	}
	leaf.NotBefore = limit.Add(-24 * time.Hour)
	if checkChain(path, 0, nil, map[[32]byte]bool{key: true}) == nil {
		t.Fatal("retired key accepted")
	}
	if checkChain(nil, 0, nil, nil) == nil {
		t.Fatal("empty path accepted")
	}
}
