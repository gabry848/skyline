/** The certificate a domain is served with, or why it has none. */
export type CertificateStatus =
	| { status: "valid"; validTo: string; issuer: string | null }
	| { status: "pending"; reason: string; nextAttemptAt: string | null }
	| { status: "failed"; reason: string }
	| { status: "unknown"; reason: string };

export type DomainCertificate = { domainId: string; host: string } & CertificateStatus;
