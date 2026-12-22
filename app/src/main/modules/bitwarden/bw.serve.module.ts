import type { ChildProcess } from "node:child_process";
import { inject, injectable } from "inversify";
import { LogModule } from "../log.module";
import { BwCliModule } from "./bw.cli.module";
import { BwServeConnection, serveArgs, serveStdio } from "./bw.serve.connection";
import { log } from "@main/utils/logs.utils";
import { BwError, type BwResponse } from "./bw.types";

/** Wait for the first answer of the CLI, which loads its vault data before serving */
const START_TIMEOUT_MS = 30_000;
/** A request without answer after this time ends the server: the ones behind it would wait forever */
const REQUEST_TIMEOUT_MS = 120_000;
/** Requests run one after the other: locking does not wait longer than this for the one in progress */
const LOCK_TIMEOUT_MS = 2000;

/**
 * Lifecycle of the `bw serve` REST API, on a private socket inherited by the CLI process ({@link BwServeConnection}).
 *
 * `bw serve` has no authentication: it never listens on a port nor a named socket, which any local process could use to
 * read an unlocked vault. Only this process holds the other end.
 */
@injectable()
export class BwServeModule extends LogModule {
	private process: ChildProcess | null = null;
	private connection: BwServeConnection | null = null;
	private starting: Promise<void> | null = null;
	private readonly exitListeners: (() => void)[] = [];

	public constructor(@inject(BwCliModule) private readonly bwCliModule: BwCliModule) {
		super("BwServeModule");
	}

	/** Called when the server exits without being stopped (e.g. a CLI crash) */
	public onUnexpectedExit(listener: () => void) {
		this.exitListeners.push(listener);
	}

	public get isRunning() {
		return this.process !== null;
	}

	/**
	 * Starts the server if needed and waits until it answers
	 */
	public async ensureStarted() {
		if (this.process && !this.starting) return;
		this.starting ??= this.start().finally(() => {
			this.starting = null;
		});
		await this.starting;
	}

	@log("info")
	private async start() {
		const child = this.bwCliModule.spawn(serveArgs, {}, { stdio: serveStdio });
		const connection = new BwServeConnection(child);

		child.stderr!.on("data", (data: Buffer) => this.logger.warn("bw serve stderr", data.toString("utf-8").slice(0, 300)));
		child.once("exit", (code, signal) => {
			this.logger.info("bw serve exited", { code, signal });
			if (this.process === child) {
				this.process = null;
				this.connection = null;
				for (const listener of this.exitListeners) listener();
			}
		});

		this.process = child;
		this.connection = connection;

		try {
			// Waits in the socket until the CLI reads it: no polling needed
			await connection.request("GET", "/status", undefined, START_TIMEOUT_MS);
		} catch (error) {
			this.logger.error("bw serve did not start", error instanceof Error ? error.message : String(error));
			if (this.process === child) await this.stop();
			throw new BwError("The Bitwarden CLI server did not start");
		}
	}

	/**
	 * Locks the vault, by stopping the server when it is busy or fails: the decrypted vault never outlives the lock
	 */
	public async lock() {
		if (!this.process) return;
		if (!(await this.tryLock())) await this.stop();
	}

	private async tryLock() {
		return await Promise.race([
			this.request("POST", "/lock").then(
				() => true,
				() => false
			),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(false), LOCK_TIMEOUT_MS)),
		]);
	}

	/**
	 * Stops the server, and the unlocked vault with it. Needed before CLI commands that write the CLI data file (login, logout, config).
	 */
	@log("info")
	public async stop() {
		const child = this.process;
		if (!child) return;

		// Cleared first: the exit that follows is expected. The decrypted vault only lives in the memory of the process
		this.process = null;
		this.connection = null;
		const exited = new Promise((resolve) => child.once("exit", resolve));
		child.kill();
		await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
	}

	/**
	 * Calls the API and unwraps its envelope; an unsuccessful answer throws a {@link BwError}
	 */
	public async request<T>(method: "GET" | "POST" | "PUT" | "DELETE", route: string, body?: unknown): Promise<T> {
		if (!this.connection) throw new BwError("The Bitwarden CLI server is not running");

		// Unhandled CLI errors answer a plain "Internal Server Error"
		const { status, text } = await this.connection.request(method, route, body, REQUEST_TIMEOUT_MS);
		let json: BwResponse<T>;
		try {
			json = JSON.parse(text) as BwResponse<T>;
		} catch {
			throw new BwError(`bw serve ${route}: HTTP ${status} ${text.slice(0, 200)}`);
		}
		if (!json.success) throw new BwError(json.message);
		return json.data;
	}
}
