# Reviewed TLS trust delta · 2026-12-15

Reference: the 121 DER fingerprints from the 2026-08-28 WASMOS snapshot in [legacy-fingerprints.json](legacy-fingerprints.json). Target: [Mozilla NSS 3.135 certdata](https://github.com/mozilla/nss/blob/NSS_3_135_RTM/lib/ckfw/builtins/certdata.txt) ([release notes](https://github.com/mozilla/nss/blob/NSS_3_135_RTM/doc/src/releases/nss_3_135.md)). This is a **snapshot comparison**, not a list of changes introduced specifically by 3.135. The root data did not change between 3.134 and 3.135. Names for old fingerprints were matched by exact SHA-256 against [NSS 3.130](https://github.com/mozilla/nss/blob/NSS_3_130_RTM/lib/ckfw/builtins/certdata.txt) and [3.120](https://github.com/mozilla/nss/blob/NSS_3_120_RTM/lib/ckfw/builtins/certdata.txt).

113 unique server-auth trust anchors = 121 − 12 + 4. Of the 113, 109 carry no NSS server distrust-after date and four carry a date. A date restricts the **leaf certificate's issuance (notBefore)**, not the date the user visits the site. The AS browser and QUIC guest both check the policy. Older guest modules without the new ABI import see only the 109 unconstrained roots.

| Difference from snapshot | Certificate | SHA-256 (DER) |
| --- | --- | --- |
| Added | SECOM TLS RSA Root CA 2024 | `1435F225C5D252D7A21948CC3CE62AECFA88001E3DD72D1CC3555100EB372F93` |
| Added | SECOM TLS ECC Root CA 2024 | `6AB2AB75F51CB4F4F0156203FBF6F646232F514BE059F62833308B82B4D72DB1` |
| Added | Telia EC TLS Root CA v3 | `098E08A91DBBF77478B96CCEB89B1413A5DA37B7C862606A955DEB07179F4326` |
| Added | Telia RSA TLS Root CA v3 | `D13DB1294C45EBC6FC86C6BBF69FA29BDFE692DFF7C713C243C7A956C6A2284C` |
| No longer a TLS anchor | Atos TrustedRoot 2011 | `F356BEA244B7A91EB35D53CA9AD7864ACE018E2D35D5F8F96DDF68A6F41AA474` |
| No longer a TLS anchor | Buypass Class 2 Root CA | `9A114025197C5BB95D94E63D55CD43790847B646B23CDF11ADA4A00EFF15FB48` |
| No longer a TLS anchor | Buypass Class 3 Root CA | `EDF7EBBCA27A2A384D387B7D4010C666E2EDB4843E4C29B4AE1D5B9332E6B24D` |
| No longer a TLS anchor | Certigna Root CA | `D48D3D23EEDB50A459E55197601C27774B9D7B18C94D5A059511A10250B93168` |
| No longer a TLS anchor | Entrust Root Certification Authority | `73C176434F1BC6D5ADF45B0E76E727287C8DE57616C1E6E6141A2B2CBC7D8E4C` |
| No longer a TLS anchor | QuoVadis Root CA 1 G3 | `8A866FD1B276B57E578E921C65828A2BED58E9F2F288054134B7F1F4BFC9CC74` |
| No longer a TLS anchor | QuoVadis Root CA 3 G3 | `88EF81DE202EB018452E43F864725CEA5FBD1FC2D9D205730709C5D8B8690F46` |
| No longer a TLS anchor | SecureSign Root CA12 | `3F034BB5704D44B2D08545A02057DE93EBF3905FCE721ACBC730C06DDAEE904E` |
| No longer a TLS anchor | ePKI Root Certification Authority | `C0A6F4DC63A24BFDCF54EF2A6A082A0A72DE35803E2FF5FF527AE5D87206DFD5` |
| No longer a TLS anchor | emSign ECC Root CA - C3 | `BC4D809B15189D78DB3E1D8CF4F9726A795DA1643CA5F1358E1DDB0EDC0D7EB3` |
| No longer a TLS anchor | emSign ECC Root CA - G3 | `86A1ECBA089C4A8D3BBE2734C612BA341D813E043CF9E8A862CD5C57A36BBE6B` |
| No longer a TLS anchor | emSign Root CA - C1 | `125609AA301DA0A249B97A8239CB6A34216F44DCAC9F3954B14292F2E8C8608F` |
| Last permitted issuance: 2026-04-15T23:59:59Z | Izenpe.com | `2530CC8E98321502BAD96F9B1FBA1B099E2D299E0F4548BB914F363BC0D4531F` |
| Last permitted issuance: 2026-09-14T23:59:59Z | DigiCert Trusted Root G4 | `552F7BDCF1A7AF9E6CE672017F4F12ABF77240C78E761AC203D1D9D20AC89988` |
| Last permitted issuance: 2026-11-16T23:59:59Z | emSign Root CA - G1 | `40F6AF0346A99AA1CD1D555A4E9CCE62C7F9634603EE406615833DC8C8D00367` |
| Last permitted issuance: 2026-08-06T07:01:00Z | Autoridad de Certificacion Firmaprofesional CIF A62634068 | `57DE0583EFD2B26E0361DA99DA9DF4648DEF7EE8441C3B728AFA9BCDE0F9B26A` |

“No longer a TLS anchor” is not necessarily explicit revocation or removal for email. A missing TLS grant and a TLS distrust date are distinct. The 24 local [blocked SPKIs](blocked-spki.json) are a separate conservative policy: 12 retired snapshot keys, four other excluded keys, and eight distinct keys from 16 incident records ([Bugzilla 2083449](https://bugzilla.mozilla.org/show_bug.cgi?id=2083449)). This is not an implementation of every [Mozilla trust modification](https://wiki.mozilla.org/CA:Root_Store_Trust_Mods) or Firefox's live revocation and CT services.

## Reproduce or update

1. Download the two inputs from [upstream.json](upstream.json). Verify the release, source digests and trust changes independently before editing pins. Never just change the expected counts to make a check green.
2. Run `node tools/update-trust.mjs /absolute/certdata.txt /absolute/impacted-intermediates.json --check`. To apply a reviewed update, omit `--check`, then rebuild `npm run catalog`. The generator emits the DER roots, constraints, deny list and matching browser constants together.
3. Run `npm run build`, `npm test`, `npm run transport:test` and `npm run test:studio`. Review both cutting dates and cross-signs. Ship the rebuilt native shell, engine and matching browser package together. The new browser requires the new Host ABI.
4. For existing installations, replace the old desktop binary and DLL, restart, then click **טעינת יישומי הבסיס מהריפו** again. A cached older application does not update by itself. No private CA or OS system-store fallback is added.
