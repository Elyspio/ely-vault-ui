import { describe, expect, it, vi } from "vite-plus/test";
import { safeEnv } from "./bw.cli.module";

vi.mock("../log.module", () => ({ LogModule: class {} }));
vi.mock("../context/main.context.module", () => ({ MainContextModule: class {} }));
vi.mock("../security/certificate.module", () => ({ CertificateModule: class {} }));

describe("safeEnv", () => {
	it("drops the variables that weaken or replace the settings of the CLI, whatever their case", () => {
		expect(
			safeEnv({
				NODE_TLS_REJECT_UNAUTHORIZED: "0",
				node_tls_reject_unauthorized: "0",
				NODE_OPTIONS: "--require evil.js",
				NODE_DEBUG: "http",
				BW_SESSION: "session",
				BW_QUIET: "true",
				BITWARDENCLI_DEBUG: "true",
			})
		).toEqual({});
	});

	it("keeps the rest: system paths, proxy and additional authorities", () => {
		const env = { PATH: "/bin", HTTPS_PROXY: "http://proxy:3128", NODE_EXTRA_CA_CERTS: "/ca.pem", NODE_USE_SYSTEM_CA: "1" };
		expect(safeEnv(env)).toEqual(env);
	});
});
