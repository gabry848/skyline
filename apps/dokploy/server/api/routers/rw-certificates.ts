import { createPrivateKey, X509Certificate } from "node:crypto";
import { db } from "@skyline/server/db";
import { certificates } from "@/server/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withPermission } from "@/server/api/trpc";

const PEM_BLOCK = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g;

export type CertInfo =
	| { ok: true; names: string[]; issuer: string | null; validFrom: string; validTo: string; chain: number; selfSigned: boolean; key: string | null }
	| { ok: false; error: string };

const field = (dn: string, k: string) => dn.split("\n").find((l) => l.startsWith(`${k}=`))?.slice(k.length + 1) ?? null;

/* Reads the leaf certificate of a PEM bundle; the names come from the SAN list, falling back to the CN. */
export function describeCertificate(pem: string): CertInfo {
	const blocks = pem.match(PEM_BLOCK) ?? [];
	if (!blocks.length) return { ok: false, error: "No certificate found: paste a PEM block that starts with -----BEGIN CERTIFICATE-----." };
	try {
		const c = new X509Certificate(blocks[0]!);
		const sans = (c.subjectAltName ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter((s) => s.startsWith("DNS:"))
			.map((s) => s.slice(4));
		const cn = field(c.subject, "CN");
		const details = c.publicKey.asymmetricKeyDetails;
		const type = c.publicKey.asymmetricKeyType?.toUpperCase() ?? null;
		return {
			ok: true,
			names: sans.length ? sans : cn ? [cn] : [],
			issuer: field(c.issuer, "O") ?? field(c.issuer, "CN"),
			validFrom: new Date(c.validFrom).toISOString(),
			validTo: new Date(c.validTo).toISOString(),
			chain: blocks.length,
			selfSigned: c.issuer === c.subject,
			key: type ? `${type}${details?.modulusLength ? ` ${details.modulusLength}` : details?.namedCurve ? ` ${details.namedCurve}` : ""}` : null,
		};
	} catch (e) {
		return { ok: false, error: `Not a valid certificate: ${e instanceof Error ? e.message : String(e)}` };
	}
}

function checkKey(certPem: string, keyPem: string): { matches: boolean | null; error: string | null } {
	const leaf = certPem.match(PEM_BLOCK)?.[0];
	if (!leaf || !keyPem.trim()) return { matches: null, error: null };
	let key: ReturnType<typeof createPrivateKey>;
	try {
		key = createPrivateKey(keyPem);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		// Traefik cannot read encrypted keys either, so this is an error and not something to prompt for.
		if (/passphrase|encrypted|bad decrypt/i.test(msg)) return { matches: false, error: "Encrypted keys are not supported: remove the passphrase first (openssl pkey -in key.pem -out plain.pem)." };
		return { matches: false, error: `Not a valid private key: ${msg}` };
	}
	try {
		return new X509Certificate(leaf).checkPrivateKey(key)
			? { matches: true, error: null }
			: { matches: false, error: "This private key belongs to a different certificate. Pick the key generated together with this certificate." };
	} catch {
		return { matches: null, error: null };
	}
}

export const rwCertificateProcedures = {
	/** Uploaded certificates with what Skyline reads from them, without the private keys. */
	certificates: withPermission("certificate", "read").query(async ({ ctx }) => {
		const rows = await db.query.certificates.findMany({
			where: eq(certificates.organizationId, ctx.session.activeOrganizationId),
			columns: { certificateId: true, name: true, certificateData: true, serverId: true },
		});
		return rows.map(({ certificateData, ...r }) => ({ ...r, info: describeCertificate(certificateData), pem: certificateData }));
	}),

	/** Checks a certificate and key before upload; a mutation so the key never lands in a URL. */
	inspectCertificate: withPermission("certificate", "create")
		.input(z.object({ certificateData: z.string(), privateKey: z.string().optional() }))
		.mutation(({ input }) => ({
			info: describeCertificate(input.certificateData),
			key: input.privateKey ? checkKey(input.certificateData, input.privateKey) : { matches: null, error: null },
		})),
};
