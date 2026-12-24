import type { ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { createTestCa } from "./test-ca";

export type AcmeOutcome = "issue" | "certificate-not-found" | "dns-problem";

type Order = { id: number; host: string; outcome: AcmeOutcome; challenge: "pending" | "valid" | "invalid"; certificate: string | null };

const problem = (type: string, detail: string, status: number) => ({ type: `urn:ietf:params:acme:error:${type}`, detail, status });

let nonces = 0;
const reply = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
	res.writeHead(status, {
		"Content-Type": status >= 400 ? "application/problem+json" : "application/json",
		"Replay-Nonce": Buffer.from(`nonce-${++nonces}`).toString("base64url"),
		...headers,
	});
	res.end(typeof body === "string" ? body : JSON.stringify(body));
};

/**
 * Just enough of Let's Encrypt (ACME, RFC 8555) for Traefik to ask for certificates. It checks nothing:
 * `outcomes` tells how the requests for each host end.
 */
export async function startFakeAcme(publicHost: string, outcomes: Record<string, AcmeOutcome>) {
	const ca = await createTestCa();
	const orders: Order[] = [];

	// Traefik only talks to an authority over HTTPS.
	const server = createServer(await ca.issue(publicHost), async (req, res) => {
		const base = `https://${publicHost}:${(server.address() as AddressInfo).port}`;
		const [, resource, id] = (req.url ?? "").split("/");
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const jws = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
		const payload = jws.payload ? JSON.parse(Buffer.from(jws.payload, "base64url").toString()) : {};

		if (resource === "directory") return reply(res, 200, { newNonce: `${base}/nonce`, newAccount: `${base}/account`, newOrder: `${base}/order`, revokeCert: `${base}/revoke`, keyChange: `${base}/key` });
		if (resource === "nonce") return reply(res, 200, "");
		if (resource === "account") return reply(res, 201, { status: "valid" }, { Location: `${base}/account/1` });
		if (resource === "order" && !id) {
			const host = payload.identifiers[0].value as string;
			orders.push({ id: orders.length + 1, host, outcome: outcomes[host]!, challenge: "pending", certificate: null });
		}
		const order = id ? orders.find((o) => o.id === Number(id))! : orders.at(-1)!;
		const expires = new Date(Date.now() + 3_600_000).toISOString();
		const identifier = { type: "dns", value: order.host };
		const orderBody = () => ({
			status: order.certificate ? "valid" : order.challenge === "valid" ? "ready" : order.challenge,
			expires,
			identifiers: [identifier],
			authorizations: [`${base}/authz/${order.id}`],
			finalize: `${base}/finalize/${order.id}`,
			...(order.certificate && { certificate: `${base}/certificate/${order.id}` }),
		});
		const challenge = () => ({
			type: "http-01",
			url: `${base}/challenge/${order.id}`,
			token: `token-${order.id}`,
			status: order.challenge,
			...(order.challenge === "invalid" && { error: problem("dns", `DNS problem: NXDOMAIN looking up A for ${order.host} - check that a DNS record exists for this domain`, 400) }),
		});

		switch (resource) {
			case "order":
				return reply(res, id ? 200 : 201, orderBody(), { Location: `${base}/order/${order.id}` });
			case "authz":
				return reply(res, 200, { status: order.challenge, identifier, challenges: [challenge()], expires });
			case "challenge":
				order.challenge = order.outcome === "dns-problem" ? "invalid" : "valid";
				return reply(res, 200, challenge(), { Link: `<${base}/authz/${order.id}>;rel="up"` });
			case "finalize":
				order.certificate = await ca.sign(order.host, Buffer.from(payload.csr, "base64url"));
				return reply(res, 200, orderBody(), { Location: `${base}/order/${order.id}` });
			case "certificate":
				if (order.outcome === "certificate-not-found") return reply(res, 404, problem("malformed", "Certificate not found", 404));
				return reply(res, 200, order.certificate, { "Content-Type": "application/pem-certificate-chain" });
			default:
				return reply(res, 404, problem("malformed", "Not found", 404));
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
	return {
		directory: `https://${publicHost}:${(server.address() as AddressInfo).port}/directory`,
		ca: ca.pem,
		requestsFor: (host: string) => orders.filter((o) => o.host === host).length,
		close: async () => {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
			await ca.remove();
		},
	};
}
