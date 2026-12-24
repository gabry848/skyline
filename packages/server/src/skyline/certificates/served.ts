import tls from "node:tls";
import { domainToASCII } from "node:url";
import { findServerById } from "../../services/server";
import { TRAEFIK_SSL_PORT } from "../../setup/traefik-setup";

const TIMEOUT_MS = 5_000;

export type ServedCertificate =
	| { kind: "valid"; validTo: string; issuer: string | null }
	/** Made for the host, but browsers refuse it. */
	| { kind: "untrusted"; reason: string }
	/** Traefik has none for the host and shows the one it signs by itself. */
	| { kind: "missing" }
	| { kind: "unreachable"; reason: string };

export type Address = { host: string; port: number };

/** The host as Traefik and certificates write it: тест.рф is xn--e1aybc.xn--p1ai. */
export const asciiHost = (host: string) => domainToASCII(host) || host;

/** Where Traefik answers, seen from the panel: a domain may still point elsewhere, or behind a CDN. */
export const traefikAddress = async (serverId: string | null): Promise<Address> => {
	const local = process.env.NODE_ENV === "production" ? "skyline-traefik" : "127.0.0.1";
	return { host: serverId ? (await findServerById(serverId)).ipAddress : local, port: TRAEFIK_SSL_PORT };
};

/** The certificate a visitor of `host` gets, with the checks a browser makes on its name, dates and chain. */
export const readServedCertificate = (host: string, address: Address) =>
	new Promise<ServedCertificate>((resolve) => {
		const servername = asciiHost(host);
		const socket = tls.connect({ ...address, servername, rejectUnauthorized: false, timeout: TIMEOUT_MS });
		const done = (result: ServedCertificate) => {
			socket.destroy();
			resolve(result);
		};
		socket.once("secureConnect", () => {
			const cert = socket.getPeerCertificate();
			if (socket.authorized) return done({ kind: "valid", validTo: new Date(cert.valid_to).toISOString(), issuer: [cert.issuer.O].flat()[0] ?? null });
			if (!cert.subject || tls.checkServerIdentity(servername, cert)) return done({ kind: "missing" });
			const expired = Date.parse(cert.valid_to) < Date.now();
			done({ kind: "untrusted", reason: expired ? `The certificate expired on ${cert.valid_to}` : `Browsers do not trust the certificate: ${socket.authorizationError}` });
		});
		socket.once("timeout", () => done({ kind: "unreachable", reason: "Traefik does not answer: timed out" }));
		socket.on("error", (error: NodeJS.ErrnoException) =>
			// With sniStrict Traefik refuses the handshake instead of showing its own certificate.
			done(error.code?.startsWith("ERR_SSL_") ? { kind: "missing" } : { kind: "unreachable", reason: `Traefik does not answer: ${error.message}` }),
		);
	});
