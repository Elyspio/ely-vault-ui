import { createHash, createPublicKey, verify } from "node:crypto";

/**
 * Signature of the update metadata (latest*.yml) by the SSH key of the publisher.
 *
 * The metadata holds the SHA-512 of the packages and comes from the same GitHub release as them: without a signature,
 * whoever can publish a release can replace both. The private key never goes to GitHub, and the public key is part of the
 * application: it must never be read from GitHub, where a stolen account could add its own.
 *
 * Also used by scripts/release/release.ts, run by Node without a bundler: only import node modules
 * here and only use erasable TypeScript syntax.
 */

/** Public keys allowed to sign a release (OpenSSH format). Losing all of them stops the automatic updates of the installed applications */
export const updateSigningKeys: readonly string[] = [
	// elydesk: signs the releases
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIspTtQrw3CzRCBTS52QES2adG4eX4inUTjZ8aLkLrOg",
	// aero-oled-fedora: backup, if the first one is lost
	"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAPOuL35iSr+QRdjM/iEblwmfWso0AuIK9veVczqHHgK",
];

/** Purpose of the signature (ssh-keygen -n): a signature made by the same key for something else (git, a file) is refused */
export const updateSignatureNamespace = "update@elyvault.elyspio.fr";

/** Suffix of the signature file, next to the signed one (ssh-keygen -Y sign) */
export const signatureExtension = ".sig";

const MAGIC = Buffer.from("SSHSIG");
const KEY_TYPE = "ssh-ed25519";
/** DER header of an Ed25519 public key (SubjectPublicKeyInfo), followed by its 32 bytes */
const ED25519_SPKI = Buffer.from("302a300506032b6570032100", "hex");

/** Reads the length-prefixed fields of the SSH formats; throws past the end */
class SshReader {
	private readonly data: Buffer;
	private offset = 0;

	public constructor(data: Buffer) {
		this.data = data;
	}

	public bytes(length: number) {
		if (this.offset + length > this.data.length) throw new Error("Truncated SSH data");
		return this.data.subarray(this.offset, (this.offset += length));
	}

	public uint32() {
		return this.bytes(4).readUInt32BE();
	}

	public string() {
		return this.bytes(this.uint32());
	}

	public end() {
		if (this.offset !== this.data.length) throw new Error("Unexpected SSH data");
	}
}

function sshString(value: Buffer | string) {
	const data = Buffer.from(value);
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	return Buffer.concat([length, data]);
}

/** Key data of an OpenSSH public key line, without its comment */
function publicKeyBlob(line: string) {
	return Buffer.from(line.trim().split(/\s+/)[1] ?? "", "base64");
}

export function isUpdateSigningKey(publicKey: string, trustedKeys = updateSigningKeys) {
	const blob = publicKeyBlob(publicKey);
	return blob.length > 0 && trustedKeys.some((key) => publicKeyBlob(key).equals(blob));
}

/**
 * Whether the armored SSH signature (format: PROTOCOL.sshsig of OpenSSH) of a text comes from a trusted Ed25519 key
 */
export function verifyUpdateSignature(content: string, armoredSignature: string, trustedKeys = updateSigningKeys): boolean {
	try {
		const armor = /^-----BEGIN SSH SIGNATURE-----\s([A-Za-z0-9+/=\s]+)-----END SSH SIGNATURE-----$/.exec(armoredSignature.trim());
		if (!armor) return false;

		const blob = new SshReader(Buffer.from(armor[1], "base64"));
		if (!blob.bytes(MAGIC.length).equals(MAGIC) || blob.uint32() !== 1) return false;
		const publicKey = blob.string();
		const namespace = blob.string();
		const reserved = blob.string();
		const hashAlgorithm = blob.string().toString();
		const signature = new SshReader(blob.string());
		blob.end();

		if (!trustedKeys.some((key) => publicKeyBlob(key).equals(publicKey))) return false;
		if (namespace.toString() !== updateSignatureNamespace || !["sha256", "sha512"].includes(hashAlgorithm)) return false;

		const key = new SshReader(publicKey);
		if (key.string().toString() !== KEY_TYPE || signature.string().toString() !== KEY_TYPE) return false;
		const rawKey = key.string();
		const rawSignature = signature.string();
		key.end();
		signature.end();
		if (rawKey.length !== 32) return false;

		const signed = Buffer.concat([
			MAGIC,
			sshString(namespace),
			sshString(reserved),
			sshString(hashAlgorithm),
			sshString(createHash(hashAlgorithm).update(content, "utf-8").digest()),
		]);
		return verify(null, signed, createPublicKey({ key: Buffer.concat([ED25519_SPKI, rawKey]), format: "der", type: "spki" }), rawSignature);
	} catch {
		return false;
	}
}
