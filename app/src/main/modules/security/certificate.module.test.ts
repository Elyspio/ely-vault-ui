import { describe, expect, it, vi } from "vite-plus/test";
import { CertificateModule } from "./certificate.module";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../log.module", () => ({ LogModule: class {} }));
vi.mock("../context/main.context.module", () => ({ MainContextModule: class {} }));
vi.mock("../i18n/i18n.module", () => ({ I18nModule: class {} }));

/* Test-only certificates (valid until 2126), their keys are not kept */

/** Authority "Test Root" */
const ROOT = `-----BEGIN CERTIFICATE-----
MIIBlDCCATugAwIBAgIUTyL29FSQz2hNd/dcElSRJCiifFEwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIyMjAwMjIzNloYDzIxMjYxMTI4
MDAyMjM2WjAUMRIwEAYDVQQDDAlUZXN0IFJvb3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAASaHHoMKTCU3isXh5+4nAGxAGjNL/jFMjzez3/uOc94W9QSaFdWhYXb
gbkd6XO609r+E7wqPfNLwtuhflLYyNMFo2kwZzAdBgNVHQ4EFgQUxQzXvfRv99Mp
N6A1ESdnU1aCQbkwHwYDVR0jBBgwFoAUxQzXvfRv99MpN6A1ESdnU1aCQbkwDwYD
VR0TAQH/BAUwAwEB/zAUBgNVHREEDTALgglUZXN0IFJvb3QwCgYIKoZIzj0EAwID
RwAwRAIgEgH4O5KNmiquyapij3X7ov7eDbV7hlqkBomFhE9ipiMCIEWntaTle1BB
66FVjEKRPGrAn4HPt/x5D12pirfaRrbf
-----END CERTIFICATE-----`;
/** Self-signed server certificate of self.test, not an authority */
const SELF_SIGNED = `-----BEGIN CERTIFICATE-----
MIIBkjCCATigAwIBAgIUD7+X9rIzD+baom8QzVu42x28QtIwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJc2VsZi50ZXN0MCAXDTI2MTIyMjAwMjIzNloYDzIxMjYxMTI4
MDAyMjM2WjAUMRIwEAYDVQQDDAlzZWxmLnRlc3QwWTATBgcqhkjOPQIBBggqhkjO
PQMBBwNCAASs8Y5rYMzSVvo0pft9c/G5XTkVn7hbKwurFZuIVeyz61OH/Y0TDY0q
Sx+EPdYWZuQD1luR8t6VBrn01cjVogCyo2YwZDAdBgNVHQ4EFgQUcBCTwOvE6/3w
GkRJ/dG+DQ5Rwt0wHwYDVR0jBBgwFoAUcBCTwOvE6/3wGkRJ/dG+DQ5Rwt0wDAYD
VR0TAQH/BAIwADAUBgNVHREEDTALgglzZWxmLnRlc3QwCgYIKoZIzj0EAwIDSAAw
RQIgZnTn8bVC+rxLtw3SS2wgt5UiyttBr2fhPEjkHt0c0OECIQCwxMkRQGGX2rxq
2yByCP6D4xlpmS5qSl1U/UAJah69Gg==
-----END CERTIFICATE-----`;
/** vault.test, issued by Test Root */
const BY_ROOT = `-----BEGIN CERTIFICATE-----
MIIBkjCCATegAwIBAgIUfOptCN3BARF8y2ksI+t7bfw4WCgwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJVGVzdCBSb290MCAXDTI2MTIyMjAwMjIzNloYDzIxMjYxMTI4
MDAyMjM2WjAVMRMwEQYDVQQDDAp2YXVsdC50ZXN0MFkwEwYHKoZIzj0CAQYIKoZI
zj0DAQcDQgAEqM1owlFuh6TaApNqxhOdjEIVi+Dch7lFrxx39Y28FZ1YbUMOW2sj
hE3i+Hm/h35oyAdWCuRuv8mfTbZdN38blqNkMGIwFQYDVR0RBA4wDIIKdmF1bHQu
dGVzdDAJBgNVHRMEAjAAMB0GA1UdDgQWBBQ9ZczQr0Q8A0UhoNQQIDo7Ec2T/zAf
BgNVHSMEGDAWgBTFDNe99G/30yk3oDURJ2dTVoJBuTAKBggqhkjOPQQDAgNJADBG
AiEA7hxFIrFHUfiP9h+2QUqUvZoX7Zxf2jzxXc36dJ5/iCoCIQCAFjdCzaKXFGrg
6S3PjbFSko56HDledmnKSM704UGYwg==
-----END CERTIFICATE-----`;
/** vault.test, signed with the key of self.test, which is not an authority */
const BY_SELF_SIGNED = `-----BEGIN CERTIFICATE-----
MIIBkTCCATegAwIBAgIUbuophdCxnfl4gkG2c4CG0wiFTAgwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJc2VsZi50ZXN0MCAXDTI2MTIyMjAwMjIzNloYDzIxMjYxMTI4
MDAyMjM2WjAVMRMwEQYDVQQDDAp2YXVsdC50ZXN0MFkwEwYHKoZIzj0CAQYIKoZI
zj0DAQcDQgAEni6LW6m6ODJY1AgxstCTED9IXyuNDuY/fZKwx5bjd3t5u6GkUOtY
DNOFD44eqg7z/fIW9LOa5b6T5cOAcwkjT6NkMGIwFQYDVR0RBA4wDIIKdmF1bHQu
dGVzdDAJBgNVHRMEAjAAMB0GA1UdDgQWBBRvuRbUTuBAPYI1pPVjxYIgf7JA6DAf
BgNVHSMEGDAWgBRwEJPA68Tr/fAaREn90b4NDlHC3TAKBggqhkjOPQQDAgNIADBF
AiEA+HGyfW1a1hLixujQ7b0oE6VhlIho1ueso2/LQM7kZFQCIFntZ+iU5Xwb04TW
Hm1IJ3erUr9KySz7PRhBR87zauFQ
-----END CERTIFICATE-----`;

function moduleTrusting(...pems: string[]) {
	const module = new CertificateModule({} as never, {} as never);
	Object.assign(module, { trusted: [{ pems }] });
	return module;
}

describe("isApprovedForChromium", () => {
	it("accepts a server whose certificate comes from an approved authority, for its host only", () => {
		const module = moduleTrusting(ROOT);
		expect(module.isApprovedForChromium("vault.test", BY_ROOT)).toBe(true);
		expect(module.isApprovedForChromium("other.test", BY_ROOT)).toBe(false);
	});

	it("accepts an approved self-signed certificate, but nothing signed with it", () => {
		const module = moduleTrusting(SELF_SIGNED);
		expect(module.isApprovedForChromium("self.test", SELF_SIGNED)).toBe(true);
		expect(module.isApprovedForChromium("vault.test", BY_SELF_SIGNED)).toBe(false);
	});

	it("refuses everything when nothing is approved", () => {
		expect(moduleTrusting().isApprovedForChromium("vault.test", BY_ROOT)).toBe(false);
	});
});
