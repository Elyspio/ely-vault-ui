import { CancellationToken, type CustomPublishOptions, type GithubOptions, HttpError, newError, parseXml } from "builder-util-runtime";
import type { AppUpdater } from "electron-updater";
import { computeReleaseNotes, GitHubProvider } from "electron-updater/out/providers/GitHubProvider";
import { parseUpdateInfo, type ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import { newUrlFromBase } from "electron-updater/out/util";
import semver from "semver";
import type { UpdateChannel } from "@shared/config/app.config";
import { appMessage } from "@shared/i18n/message";
import { pickReleaseTag } from "./update.status";
import { signatureExtension, updateSigningKeys, verifyUpdateSignature } from "./update.signature";

type ReleaseInfo = Awaited<ReturnType<GitHubProvider["getLatestVersion"]>>;

function unsignedError(tag: string) {
	return newError(appMessage("updateNotSigned", { version: tag.replace(/^v/, "") }), "ERR_UPDATER_INVALID_SIGNATURE");
}

const tagRegExp = /\/tag\/(v?[^/]+)$/;

/**
 * Update provider of electron-updater (custom provider) reading the GitHub releases of the repository.
 *
 * The GitHub provider only follows the releases of one prerelease channel: here a channel also follows the more stable
 * releases (dev → beta → stable) and the highest version wins ({@link pickReleaseTag}). Every release ships
 * latest*.yml (scripts/release/release.ts), downloads and SHA-512 checks are unchanged. The Atom feed can list tags
 * whose release is still a draft: only versions with publicly downloadable update metadata are offered.
 *
 * The metadata must be signed by the publisher ({@link verifyUpdateSignature}) and describe the version of its tag. Otherwise
 * the check fails instead of falling back to another version: the release was not published by scripts/release/release.ts.
 */
export function releaseProvider(owner: string, repo: string, getChannel: () => UpdateChannel, signingKeys = updateSigningKeys): CustomPublishOptions {
	class ReleaseProvider extends GitHubProvider {
		private readonly releasesPath = `/${owner}/${repo}/releases`;

		public constructor(
			options: CustomPublishOptions,
			private readonly appUpdater: AppUpdater,
			runtimeOptions: ProviderRuntimeOptions
		) {
			super({ ...options, provider: "github", owner, repo } satisfies GithubOptions, appUpdater, runtimeOptions);
		}

		public override async getLatestVersion(): Promise<ReleaseInfo> {
			const cancellationToken = new CancellationToken();
			const feedXml = await this.httpRequest(
				newUrlFromBase(`${this.releasesPath}.atom`, this.baseUrl),
				{ accept: "application/xml, application/atom+xml, text/xml, */*" },
				cancellationToken
			);
			const feed = parseXml(feedXml ?? "");
			const releases = feed.getElements("entry").flatMap((entry) => {
				const tag = tagRegExp.exec(entry.element("link").attribute("href"))?.[1];
				return tag ? [{ tag, entry }] : [];
			});

			const channelFile = `${this.getDefaultChannelName()}.yml`;
			const channel = getChannel();
			let candidates = releases;
			while (candidates.length > 0) {
				const tag = pickReleaseTag(
					candidates.map((release) => release.tag),
					channel
				);
				const release = candidates.find((candidate) => candidate.tag === tag);
				if (!release) break;
				const channelFileUrl = newUrlFromBase(`${this.releasesPath}/download/${release.tag}/${channelFile}`, this.baseUrl);
				let rawData: string | null;
				try {
					rawData = await this.httpRequest(channelFileUrl, null, cancellationToken);
				} catch (error) {
					if (!(error instanceof HttpError) || error.statusCode !== 404) throw error;
					// Drafts and releases without metadata for this platform cannot be downloaded yet.
					candidates = candidates.filter((candidate) => candidate.tag !== tag);
					continue;
				}
				await this.checkSignature(release.tag, channelFile, rawData ?? "", cancellationToken);
				const info = parseUpdateInfo(rawData, channelFile, channelFileUrl);
				// Signed metadata of another version published again under this tag
				if (info.version !== semver.clean(release.tag)) throw unsignedError(release.tag);
				info.releaseName ??= release.entry.elementValueOrEmpty("title");
				info.releaseNotes ??= computeReleaseNotes(this.appUpdater.currentVersion, this.appUpdater.fullChangelog, feed, release.entry);
				return { tag: release.tag, ...info };
			}
			throw newError("No published versions on GitHub", "ERR_UPDATER_NO_PUBLISHED_VERSIONS");
		}

		private async checkSignature(tag: string, channelFile: string, content: string, cancellationToken: CancellationToken) {
			const url = newUrlFromBase(`${this.releasesPath}/download/${tag}/${channelFile}${signatureExtension}`, this.baseUrl);
			let signature: string | null;
			try {
				signature = await this.httpRequest(url, null, cancellationToken);
			} catch (error) {
				if (error instanceof HttpError && error.statusCode === 404) throw unsignedError(tag);
				throw error;
			}
			if (!verifyUpdateSignature(content, signature ?? "", signingKeys)) throw unsignedError(tag);
		}
	}

	return { provider: "custom", updateProvider: ReleaseProvider, owner, repo };
}
