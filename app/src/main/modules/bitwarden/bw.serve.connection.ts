import http from "node:http";
import type { ChildProcess, StdioOptions } from "node:child_process";
import type { Duplex } from "node:stream";

/** File descriptor of the socket in the CLI process, right after stdin, stdout and stderr */
const SOCKET_FD = 3;
/** Port of the Host header only (the CLI refuses unknown hosts): nothing listens on it */
const HOST_PORT = 8087;

/** `bw serve` on the socket it inherits, already connected to this process, instead of a TCP port */
export const serveArgs = ["serve", "--hostname", `fd+connected://${SOCKET_FD}`, "--port", String(HOST_PORT)];

/** stdio of the `bw serve` process: the fourth entry is the socket (Windows needs overlapped I/O to use it as one) */
export const serveStdio: StdioOptions = ["ignore", "pipe", "pipe", process.platform === "win32" ? "overlapped" : "pipe"];

const CLOSED = "The connection to the Bitwarden CLI is closed";

/** Gives the one socket shared with the CLI process: a closed connection cannot be opened again */
class SocketAgent extends http.Agent {
	private used = false;

	public constructor(private readonly socket: Duplex) {
		super({ keepAlive: true, maxSockets: 1 });
	}

	public override createConnection(_options: http.ClientRequestArgs, callback?: (error: Error | null, socket: Duplex) => void) {
		if (this.used || this.socket.destroyed) {
			// Reported through the callback: a throw would be uncaught for a request waiting for the socket
			callback?.(new Error(CLOSED), this.socket);
			return undefined;
		}
		this.used = true;
		return this.socket;
	}
}

/**
 * HTTP client of a `bw serve` process on its private socket (pipe on Windows, socket pair elsewhere).
 *
 * `bw serve` has no authentication. The socket has no address: it only exists as handles of the two processes, so no other
 * process can connect to it, unlike a port on 127.0.0.1. Requests run one after the other on this single connection.
 */
export class BwServeConnection {
	private readonly socket: Duplex;
	private readonly agent: SocketAgent;
	/** Requests without answer yet: the agent forgets the waiting ones when the connection closes */
	private readonly pending = new Set<(error: Error) => void>();

	public constructor(child: ChildProcess) {
		this.socket = child.stdio[SOCKET_FD] as Duplex;
		// Between two requests nobody else listens: an error without listener would crash the main process
		this.socket.on("error", () => undefined);
		this.socket.once("close", () => {
			for (const fail of this.pending) fail(new Error(CLOSED));
		});
		this.agent = new SocketAgent(this.socket);
	}

	/**
	 * Sends a request and reads the whole answer. Past `timeoutMs` the connection is closed: `bw serve` ends with it.
	 */
	public request(method: string, route: string, body?: unknown, timeoutMs = 0): Promise<{ status: number; text: string }> {
		return new Promise((resolve, reject) => {
			if (this.socket.destroyed) {
				reject(new Error(CLOSED));
				return;
			}
			const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
			const timer = timeoutMs > 0 ? setTimeout(() => this.close(), timeoutMs) : undefined;
			const settle = () => {
				clearTimeout(timer);
				this.pending.delete(fail);
			};
			const fail = (error: Error) => {
				settle();
				reject(error);
			};
			this.pending.add(fail);

			const request = http.request(
				{
					agent: this.agent,
					host: "localhost",
					port: HOST_PORT,
					method,
					path: route,
					headers: payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {},
				},
				(response) => {
					const chunks: Buffer[] = [];
					response.on("data", (chunk: Buffer) => chunks.push(chunk));
					response.once("error", fail);
					response.once("end", () => {
						settle();
						resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf-8") });
					});
				}
			);
			request.on("error", fail);
			request.end(payload);
		});
	}

	public close() {
		this.socket.destroy();
	}
}
