package trust

import (
	"crypto/sha256"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

//go:embed roots.json
var roots []byte

//go:embed blocked-spki.json
var blocked []byte

//go:embed policy.json
var policy []byte

type entry struct {
	SHA256              string
	SPKI                string
	ServerDistrustAfter *int64
}

func checkChain(chain []*x509.Certificate, limit int64, cuts map[[32]byte]int64, deny map[[32]byte]bool) error {
	if len(chain) == 0 || chain[0].NotBefore.IsZero() {
		return errors.New("no issuance date")
	}
	issued := chain[0].NotBefore
	if limit > 0 && issued.After(time.UnixMilli(limit)) {
		return errors.New("root issuance limit exceeded")
	}
	for _, c := range chain {
		key := sha256.Sum256(c.RawSubjectPublicKeyInfo)
		if deny[key] || (cuts[key] > 0 && issued.After(time.UnixMilli(cuts[key]))) {
			return errors.New("distrusted path key")
		}
	}
	return nil
}

// No platform roots, private keys, or trust input from rendered pages.
func Profile() (*x509.CertPool, map[[32]byte]bool, error) {
	pool := x509.NewCertPool()
	deny := map[[32]byte]bool{}
	var certs, keys []string
	if json.Unmarshal(roots, &certs) != nil || json.Unmarshal(blocked, &keys) != nil || len(keys) == 0 || len(certs) == 0 {
		return nil, nil, errors.New("missing trust profile")
	}
	var entries []entry
	if json.Unmarshal(policy, &entries) != nil || len(entries) != len(certs) {
		return nil, nil, errors.New("missing TLS policy")
	}
	cuts := map[[32]byte]int64{}
	for i, s := range certs {
		der, e := base64.StdEncoding.DecodeString(s)
		if e != nil {
			return nil, nil, e
		}
		x, e := x509.ParseCertificate(der)
		if e != nil {
			return nil, nil, e
		}
		r := entries[i]
		h, k := sha256.Sum256(x.Raw), sha256.Sum256(x.RawSubjectPublicKeyInfo)
		if !x.IsCA || !strings.EqualFold(hex.EncodeToString(h[:]), r.SHA256) || !strings.EqualFold(hex.EncodeToString(k[:]), r.SPKI) || r.ServerDistrustAfter == nil || *r.ServerDistrustAfter < 0 {
			return nil, nil, errors.New("inconsistent TLS policy")
		}
		limit := *r.ServerDistrustAfter
		if limit > 0 && (cuts[k] == 0 || limit < cuts[k]) {
			cuts[k] = limit
		}
		pool.AddCertWithConstraint(x, func(chain []*x509.Certificate) error { return checkChain(chain, limit, cuts, deny) })
	}
	for _, s := range keys {
		b, e := hex.DecodeString(s)
		if e != nil || len(b) != 32 {
			return nil, nil, errors.New("invalid distrust pin")
		}
		deny[[32]byte(b)] = true
	}
	return pool, deny, nil
}
