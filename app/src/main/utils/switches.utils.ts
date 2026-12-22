/**
 * Chromium switches refused by the packaged application: they give another process control of the page (debugging port),
 * or weaken the certificate checks and the isolation of the page.
 *
 * `--no-sandbox` is not listed: the AppImage launcher adds it on Linux systems without user namespaces.
 */
export const unsafeSwitches = [
	"remote-debugging-port",
	"remote-debugging-pipe",
	"remote-debugging-address",
	"ignore-certificate-errors",
	"ignore-certificate-errors-spki-list",
	"allow-insecure-localhost",
	"disable-web-security",
	"disable-site-isolation-trials",
	"load-extension",
	"host-rules",
	"host-resolver-rules",
	"ssl-key-log-file",
	"js-flags",
];
