import { describe, expect, it } from "vite-plus/test";
import { isUpdateSigningKey, updateSigningKeys, verifyUpdateSignature } from "./update.signature";

// Made by ssh-keygen -Y sign with a key generated for this test, then deleted
const publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMwUrzdkB6ql/+vQSfo/wZ2qw2yq2yKr2FHBErKO070T";
const content = "version: 1.2.3\nfiles:\n  - url: app.exe\n    sha512: abc\n";
const signature = `-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgzBSvN2QHqqX/69BJ+j/BnarDbK
rbIqvYUcESso7TvRMAAAAadXBkYXRlQGVseXZhdWx0LmVseXNwaW8uZnIAAAAAAAAABnNo
YTUxMgAAAFMAAAALc3NoLWVkMjU1MTkAAABAUbzEKdGyQoMmjCrDeY57sYhw/7DVoOORgk
0TNoMAZBo1/ZYgAp3fUNPkag1/RKlUFnWN58vEUWX+55URzD38AQ==
-----END SSH SIGNATURE-----
`;
/** Same key and content, signed for git (-n git) */
const gitSignature = `-----BEGIN SSH SIGNATURE-----
U1NIU0lHAAAAAQAAADMAAAALc3NoLWVkMjU1MTkAAAAgzBSvN2QHqqX/69BJ+j/BnarDbK
rbIqvYUcESso7TvRMAAAADZ2l0AAAAAAAAAAZzaGE1MTIAAABTAAAAC3NzaC1lZDI1NTE5
AAAAQMq1a2rVH6UGUIhiACQI3Z7PRqH4oD1ptKthpkUVjCYSaBJpvksmHrztEvDQ/m60yU
LVkvgeD9/jLC/fgMhwaAM=
-----END SSH SIGNATURE-----
`;

describe("update signature", () => {
	it("accepts a signature made by ssh-keygen with a trusted key", () => {
		expect(verifyUpdateSignature(content, signature, [publicKey])).toBe(true);
		expect(verifyUpdateSignature(content, signature.replaceAll("\n", "\r\n"), [updateSigningKeys[0], publicKey])).toBe(true);
	});

	it("refuses a changed content", () => {
		expect(verifyUpdateSignature(content.replace("abc", "abd"), signature, [publicKey])).toBe(false);
	});

	it("refuses a key the application does not contain", () => {
		expect(verifyUpdateSignature(content, signature)).toBe(false);
		expect(verifyUpdateSignature(content, signature, [])).toBe(false);
	});

	it("refuses a signature made for another purpose", () => {
		expect(verifyUpdateSignature(content, gitSignature, [publicKey])).toBe(false);
	});

	it("refuses any changed byte and malformed signatures", () => {
		const [begin, ...lines] = signature.trim().split("\n");
		const end = lines.pop()!;
		const blob = Buffer.from(lines.join(""), "base64");
		const armor = (data: Buffer) => [begin, data.toString("base64"), end].join("\n");
		expect(verifyUpdateSignature(content, armor(blob), [publicKey])).toBe(true);
		for (let index = 0; index < blob.length; index++) {
			const changed = Buffer.from(blob);
			changed[index] ^= 1;
			expect(verifyUpdateSignature(content, armor(changed), [publicKey]), `byte ${index}`).toBe(false);
		}
		expect(verifyUpdateSignature(content, armor(blob.subarray(0, -1)), [publicKey])).toBe(false);
		expect(verifyUpdateSignature(content, armor(Buffer.concat([blob, Buffer.from([0])])), [publicKey])).toBe(false);
		for (const malformed of ["", "Not Found", begin + end]) expect(verifyUpdateSignature(content, malformed, [publicKey])).toBe(false);
	});

	it("recognizes the signing keys of the application", () => {
		expect(updateSigningKeys.length).toBeGreaterThan(0);
		for (const key of updateSigningKeys) expect(isUpdateSigningKey(`${key} someone@computer\n`)).toBe(true);
		expect(isUpdateSigningKey(publicKey)).toBe(false);
		expect(isUpdateSigningKey("")).toBe(false);
	});
});
