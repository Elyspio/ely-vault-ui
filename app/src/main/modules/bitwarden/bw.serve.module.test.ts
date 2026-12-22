import { type ChildProcess, spawn, type StdioOptions } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { BwServeModule } from "./bw.serve.module";
import type { BwCliModule } from "./bw.cli.module";

vi.mock("../log.module", () => ({
	LogModule: class {
		public logger = { info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined };
	},
}));
vi.mock("./bw.cli.module", () => ({ BwCliModule: class {} }));

/** Serves the inherited socket exactly like `bw serve --hostname fd+connected://3`: `/slow` never answers, `/exit` crashes */
const FAKE_CLI = `
const http = require("node:http"), net = require("node:net");
let served = 0;
const server = http.createServer(async (req, res) => {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	if (req.url === "/exit") process.exit(3);
	if (req.url === "/slow") return;
	if (req.url === "/plain") { res.statusCode = 500; return res.end("Internal Server Error"); }
	if (req.url === "/refused") return res.end(JSON.stringify({ success: false, message: "Vault is locked." }));
	res.end(JSON.stringify({ success: true, data: { url: req.url, host: req.headers.host, origin: req.headers.origin ?? null, body: Buffer.concat(chunks).toString(), served: ++served, args: process.argv.slice(1) } }));
});
server.keepAliveTimeout = 0; server.headersTimeout = 0; server.timeout = 0;
const socket = new net.Socket({ fd: 3, readable: true, writable: true });
socket.pause(); server.emit("connection", socket); socket.resume();
socket.once("close", () => process.exit(0));
`;

type Echo = { url: string; host: string; origin: string | null; body: string; served: number; args: string[] };

const children: ChildProcess[] = [];

function createModule() {
	const cli = {
		spawn: (args: string[], _env: Record<string, string>, options: { stdio?: StdioOptions }) => {
			const child = spawn(process.execPath, ["-e", FAKE_CLI, "--", ...args], { stdio: options.stdio, windowsHide: true });
			children.push(child);
			return child;
		},
	} as unknown as BwCliModule;
	return new BwServeModule(cli);
}

afterEach(() => {
	for (const child of children.splice(0)) child.kill();
});

describe("BwServeModule", () => {
	it("talks to the CLI through the inherited socket, without any port", async () => {
		const module = createModule();
		await module.ensureStarted();

		const echo = await module.request<Echo>("POST", "/unlock", { password: "pâsswörd" });

		expect(echo.args).toEqual(["serve", "--hostname", "fd+connected://3", "--port", "8087"]);
		// The CLI refuses other hosts, and any Origin header
		expect(echo.host).toBe("localhost:8087");
		expect(echo.origin).toBeNull();
		expect(JSON.parse(echo.body)).toEqual({ password: "pâsswörd" });
	});

	it("runs concurrent requests one after the other on the same connection", async () => {
		const module = createModule();
		await module.ensureStarted();

		const answers = await Promise.all(["/a", "/b", "/c"].map((route) => module.request<Echo>("GET", route)));

		expect(answers.map(({ url }) => url)).toEqual(["/a", "/b", "/c"]);
		// The first request is the one of the start
		expect(answers.map(({ served }) => served)).toEqual([2, 3, 4]);
	});

	it("unwraps the errors of the CLI", async () => {
		const module = createModule();
		await module.ensureStarted();

		await expect(module.request("GET", "/refused")).rejects.toThrow("Vault is locked.");
		await expect(module.request("GET", "/plain")).rejects.toThrow("bw serve /plain: HTTP 500 Internal Server Error");
	});

	it("keeps the server when it locks at once, stops it when a request blocks the lock", async () => {
		const module = createModule();
		await module.ensureStarted();
		await module.lock();
		expect(module.isRunning).toBe(true);

		const blocked = module.request("GET", "/slow").catch((error: Error) => error);
		await module.lock();

		expect(module.isRunning).toBe(false);
		expect(await blocked).toBeInstanceOf(Error);
		await expect(module.request("GET", "/status")).rejects.toThrow("not running");
	});

	it("fails every waiting request when the CLI dies, tells it, and starts again", async () => {
		const module = createModule();
		const exited = vi.fn();
		module.onUnexpectedExit(exited);
		await module.ensureStarted();

		const results = await Promise.allSettled([module.request("GET", "/exit"), module.request("GET", "/a"), module.request("GET", "/b")]);

		expect(results.map(({ status }) => status)).toEqual(["rejected", "rejected", "rejected"]);
		await vi.waitFor(() => expect(exited).toHaveBeenCalledOnce());
		expect(module.isRunning).toBe(false);

		await module.ensureStarted();
		expect((await module.request<Echo>("GET", "/again")).url).toBe("/again");
	});
});
