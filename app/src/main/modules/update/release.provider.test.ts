import { describe, expect, it, vi } from "vite-plus/test";
import { HttpError } from "builder-util-runtime";
import type { AppUpdater } from "electron-updater";
import type { GitHubProvider } from "electron-updater/out/providers/GitHubProvider";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { RequestOptions } from "node:http";
import semver from "semver";
import { releaseProvider } from "./release.provider";
import { updateSignatureNamespace } from "./update.signature";
import type { UpdateChannel } from "@shared/config/app.config";
import { appMessage } from "@shared/i18n/message";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");

function sshFields(...fields: (Buffer | string)[]) {
	return Buffer.concat(
		fields.flatMap((field) => {
			const length = Buffer.alloc(4);
			length.writeUInt32BE(Buffer.byteLength(field));
			return [length, Buffer.from(field)];
		})
	);
}

const publicBlob = sshFields("ssh-ed25519", publicKey.export({ format: "der", type: "spki" }).subarray(-32));

/** Same result as ssh-keygen -Y sign (its real output is checked in update.signature.test.ts) */
function signed(content: string) {
	const header = ["", "sha512"];
	const data = Buffer.concat([Buffer.from("SSHSIG"), sshFields(updateSignatureNamespace, ...header, createHash("sha512").update(content).digest())]);
	const signature = sshFields("ssh-ed25519", sign(null, data, privateKey));
	const blob = Buffer.concat([Buffer.from("SSHSIG"), Buffer.from([0, 0, 0, 1]), sshFields(publicBlob, updateSignatureNamespace, ...header, signature)]);
	return `-----BEGIN SSH SIGNATURE-----\n${blob.toString("base64")}\n-----END SSH SIGNATURE-----\n`;
}

function feed(tags: string[]) {
	return `<feed>${tags.map((tag) => `<entry><link href="https://github.com/o/r/releases/tag/${tag}"/><title>${tag}</title><content>Notes for ${tag}</content></entry>`).join("")}</feed>`;
}

function updateInfo(version: string) {
	return `version: ${version}\nfiles:\n  - url: app.exe\n    sha512: verified-by-electron-updater\nreleaseDate: 2026-10-12T00:00:00.000Z\n`;
}

function provider(tags: string[], assets: Record<string, string | Error>, channel: UpdateChannel = "stable", platform: "win32" | "linux" = "win32") {
	const request = vi.fn(async (options: RequestOptions) => {
		const path = String(options.path);
		if (path.endsWith(".atom")) return feed(tags);
		// The assets are signed, unless their signature is given
		const content = assets[path.replace(/\.sig$/, "")];
		const result = assets[path] ?? (path.endsWith(".sig") && typeof content === "string" ? signed(content) : undefined);
		if (result instanceof Error) throw result;
		if (result === undefined) throw new Error(`Unexpected request: ${path}`);
		return result;
	});
	const options = releaseProvider("o", "r", () => channel, [`ssh-ed25519 ${publicBlob.toString("base64")}`]);
	const updater = { currentVersion: new semver.SemVer("0.3.2"), fullChangelog: false } as AppUpdater;
	const runtime = { platform, executor: { request }, isUseMultipleRangeRequest: false } as unknown as ProviderRuntimeOptions;
	const instance = new options.updateProvider!(options, updater, runtime) as GitHubProvider;
	return { instance, request };
}

describe("release provider", () => {
	it("falls back from a draft tag in the feed to the latest downloadable release", async () => {
		const { instance, request } = provider(["v0.4.1", "v0.4.0"], {
			"/o/r/releases/download/v0.4.1/latest.yml": new HttpError(404, "Not Found"),
			"/o/r/releases/download/v0.4.0/latest.yml": updateInfo("0.4.0"),
		});
		await expect(instance.getLatestVersion()).resolves.toMatchObject({ tag: "v0.4.0", version: "0.4.0", releaseName: "v0.4.0", releaseNotes: "Notes for v0.4.0" });
		expect(request.mock.calls.map(([options]) => options.path)).toEqual([
			"/o/r/releases.atom",
			"/o/r/releases/download/v0.4.1/latest.yml",
			"/o/r/releases/download/v0.4.0/latest.yml",
			"/o/r/releases/download/v0.4.0/latest.yml.sig",
		]);
	});

	it("reports no published versions when every eligible release returns 404", async () => {
		const { instance } = provider(["v0.4.1", "v0.4.0", "v0.5.0-dev.1"], {
			"/o/r/releases/download/v0.4.1/latest.yml": new HttpError(404),
			"/o/r/releases/download/v0.4.0/latest.yml": new HttpError(404),
		});
		await expect(instance.getLatestVersion()).rejects.toMatchObject({ code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS" });
	});

	it("uses platform metadata and keeps the highest eligible version after several unavailable tags", async () => {
		const { instance, request } = provider(
			["v0.4.0", "v0.5.0-beta.1", "v0.6.0-dev.1", "v0.4.2", "v0.5.0-dev.1"],
			{
				"/o/r/releases/download/v0.6.0-dev.1/latest-linux.yml": new HttpError(404),
				"/o/r/releases/download/v0.5.0-dev.1/latest-linux.yml": new HttpError(404),
				"/o/r/releases/download/v0.5.0-beta.1/latest-linux.yml": updateInfo("0.5.0-beta.1"),
			},
			"dev",
			"linux"
		);
		const info = await instance.getLatestVersion();
		expect(info).toMatchObject({ tag: "v0.5.0-beta.1", version: "0.5.0-beta.1" });
		expect(request).toHaveBeenCalledTimes(5);
		const files = instance.resolveFiles(info);
		expect(files[0].url.href).toBe("https://github.com/o/r/releases/download/v0.5.0-beta.1/app.exe");
		expect(files[0].info.sha512).toBe("verified-by-electron-updater");
	});

	it.each([403, 429, 500])("preserves HTTP %i errors instead of hiding them with an older release", async (statusCode) => {
		const error = new HttpError(statusCode);
		const { instance, request } = provider(["v0.4.1", "v0.4.0"], { "/o/r/releases/download/v0.4.1/latest.yml": error });
		await expect(instance.getLatestVersion()).rejects.toBe(error);
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("preserves network errors", async () => {
		const error = new Error("net::ERR_INTERNET_DISCONNECTED");
		const { instance } = provider(["v0.4.1", "v0.4.0"], { "/o/r/releases/download/v0.4.1/latest.yml": error });
		await expect(instance.getLatestVersion()).rejects.toBe(error);
	});

	it("preserves malformed update metadata errors", async () => {
		const { instance } = provider(["v0.4.1", "v0.4.0"], { "/o/r/releases/download/v0.4.1/latest.yml": "version: [" });
		await expect(instance.getLatestVersion()).rejects.toMatchObject({ code: "ERR_UPDATER_INVALID_UPDATE_INFO" });
	});

	it("refuses an unsigned release instead of falling back to an older one", async () => {
		const { instance, request } = provider(["v0.4.1", "v0.4.0"], {
			"/o/r/releases/download/v0.4.1/latest.yml": updateInfo("0.4.1"),
			"/o/r/releases/download/v0.4.1/latest.yml.sig": new HttpError(404),
			"/o/r/releases/download/v0.4.0/latest.yml": updateInfo("0.4.0"),
		});
		await expect(instance.getLatestVersion()).rejects.toMatchObject({
			code: "ERR_UPDATER_INVALID_SIGNATURE",
			message: appMessage("updateNotSigned", { version: "0.4.1" }),
		});
		expect(request).toHaveBeenCalledTimes(3);
	});

	it("refuses update metadata changed after its signature", async () => {
		const { instance } = provider(["v0.4.1"], {
			"/o/r/releases/download/v0.4.1/latest.yml": updateInfo("0.4.1").replace("verified", "replaced"),
			"/o/r/releases/download/v0.4.1/latest.yml.sig": signed(updateInfo("0.4.1")),
		});
		await expect(instance.getLatestVersion()).rejects.toMatchObject({ code: "ERR_UPDATER_INVALID_SIGNATURE" });
	});

	it("refuses the signed metadata of another version published under a higher tag", async () => {
		const { instance } = provider(["v9.0.0"], { "/o/r/releases/download/v9.0.0/latest.yml": updateInfo("0.4.0") });
		await expect(instance.getLatestVersion()).rejects.toMatchObject({ code: "ERR_UPDATER_INVALID_SIGNATURE" });
	});

	it("preserves network errors while reading the signature", async () => {
		const error = new HttpError(503);
		const { instance } = provider(["v0.4.1"], { "/o/r/releases/download/v0.4.1/latest.yml": updateInfo("0.4.1"), "/o/r/releases/download/v0.4.1/latest.yml.sig": error });
		await expect(instance.getLatestVersion()).rejects.toBe(error);
	});

	it("retries the latest tag on the next check after a draft is published", async () => {
		const assets = {
			"/o/r/releases/download/v0.4.1/latest.yml": new HttpError(404) as string | Error,
			"/o/r/releases/download/v0.4.0/latest.yml": updateInfo("0.4.0"),
		};
		const { instance } = provider(["v0.4.1", "v0.4.0"], assets);
		await expect(instance.getLatestVersion()).resolves.toMatchObject({ version: "0.4.0" });
		assets["/o/r/releases/download/v0.4.1/latest.yml"] = updateInfo("0.4.1");
		await expect(instance.getLatestVersion()).resolves.toMatchObject({ version: "0.4.1" });
	});
});
