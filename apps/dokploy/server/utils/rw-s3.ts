import { createHash, createHmac } from "node:crypto";
import http from "node:http";
import https from "node:https";

/* Minimal path-style S3 client (SigV4) for the MinIO buckets the UI creates.
   No S3 SDK is a dependency of the app and these few calls do not justify adding one. */
export type S3Target = {
	endpoint: string;
	accessKey: string;
	secretKey: string;
	region: string;
	bucket: string;
};

export type S3Object = { key: string; size: number; lastModified: string; etag: string };

const sha256 = (d: string | Buffer) => createHash("sha256").update(d).digest("hex");
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
const enc = (s: string) =>
	encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encKey = (key: string) => key.split("/").map(enc).join("/");
const canonicalQuery = (q: Record<string, string>) =>
	Object.keys(q)
		.sort()
		.map((k) => `${enc(k)}=${enc(q[k] ?? "")}`)
		.join("&");

function stamp() {
	const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
	return { amzDate, date: amzDate.slice(0, 8) };
}

function signature(t: S3Target, date: string, stringToSign: string) {
	const key = hmac(hmac(hmac(hmac(`AWS4${t.secretKey}`, date), t.region), "s3"), "aws4_request");
	return createHmac("sha256", key).update(stringToSign).digest("hex");
}

const objectPath = (t: S3Target, key?: string) => `/${t.bucket}${key ? `/${encKey(key)}` : ""}`;

export class S3Error extends Error {
	constructor(
		public status: number,
		public code: string,
		message: string,
	) {
		super(message);
	}
}

export async function s3Request(
	t: S3Target,
	opts: { method: string; key?: string; query?: Record<string, string>; body?: Buffer | string; contentType?: string; timeoutMs?: number },
) {
	const url = new URL(t.endpoint);
	const path = objectPath(t, opts.key);
	const query = opts.query ?? {};
	const body = opts.body ?? "";
	const { amzDate, date } = stamp();
	const payloadHash = sha256(body);
	const headers: Record<string, string> = {
		host: url.host,
		"x-amz-content-sha256": payloadHash,
		"x-amz-date": amzDate,
		...(opts.contentType ? { "content-type": opts.contentType } : {}),
	};
	const names = Object.keys(headers).sort();
	const canonical = [
		opts.method,
		path,
		canonicalQuery(query),
		names.map((k) => `${k}:${headers[k]!.trim()}\n`).join(""),
		names.join(";"),
		payloadHash,
	].join("\n");
	const scope = `${date}/${t.region}/s3/aws4_request`;
	const sig = signature(t, date, ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n"));
	const qs = canonicalQuery(query);
	const lib = url.protocol === "https:" ? https : http;
	return await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
		const req = lib.request(
			{
				method: opts.method,
				hostname: url.hostname,
				port: url.port || (url.protocol === "https:" ? 443 : 80),
				path: `${path}${qs ? `?${qs}` : ""}`,
				headers: {
					...headers,
					authorization: `AWS4-HMAC-SHA256 Credential=${t.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}`,
					"content-length": String(Buffer.byteLength(body)),
				},
				timeout: opts.timeoutMs ?? 15000,
			},
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (c: Buffer) => chunks.push(c));
				res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
			},
		);
		req.on("timeout", () => req.destroy(new Error(`S3 request to ${url.host} timed out`)));
		req.on("error", reject);
		req.end(body);
	});
}

const unxml = (s: string) =>
	s.replace(/&(lt|gt|amp|quot|apos|#\d+);/g, (_, e: string) =>
		e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : e === "quot" ? '"' : e === "apos" ? "'" : String.fromCharCode(Number(e.slice(1))),
	);
const tag = (xml: string, name: string) => {
	const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
	return m ? unxml(m[1]!) : "";
};
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);

async function ok(t: S3Target, opts: Parameters<typeof s3Request>[1]) {
	const res = await s3Request(t, opts);
	if (res.status >= 300) {
		const xml = res.body.toString("utf8");
		throw new S3Error(res.status, tag(xml, "Code") || `HTTP ${res.status}`, tag(xml, "Message") || `S3 request failed with status ${res.status}`);
	}
	return res;
}

export async function s3List(t: S3Target, prefix = "", delimiter = "/", token?: string) {
	const res = await ok(t, {
		method: "GET",
		query: { "list-type": "2", prefix, delimiter, "max-keys": "1000", ...(token ? { "continuation-token": token } : {}) },
	});
	const xml = res.body.toString("utf8");
	return {
		objects: tags(xml, "Contents").map(
			(c): S3Object => ({ key: tag(c, "Key"), size: Number(tag(c, "Size") || 0), lastModified: tag(c, "LastModified"), etag: tag(c, "ETag").replace(/"/g, "") }),
		),
		prefixes: tags(xml, "CommonPrefixes").map((p) => tag(p, "Prefix")),
		truncated: tag(xml, "IsTruncated") === "true",
		nextToken: tag(xml, "NextContinuationToken") || undefined,
	};
}

/* Object count and total size; walks every page so it is only used for the bucket summary. */
export async function s3Usage(t: S3Target, limit = 20) {
	let objects = 0;
	let bytes = 0;
	let token: string | undefined;
	for (let page = 0; page < limit; page++) {
		const r = await s3List(t, "", "", token);
		objects += r.objects.length;
		bytes += r.objects.reduce((n, o) => n + o.size, 0);
		if (!r.truncated || !r.nextToken) return { objects, bytes, complete: true };
		token = r.nextToken;
	}
	return { objects, bytes, complete: false };
}

export const s3Put = (t: S3Target, key: string, body: Buffer | string, contentType = "application/octet-stream") =>
	ok(t, { method: "PUT", key, body, contentType });

export const s3Delete = (t: S3Target, key: string) => ok(t, { method: "DELETE", key });

export async function s3EnsureBucket(t: S3Target) {
	const head = await s3Request(t, { method: "HEAD", timeoutMs: 5000 });
	if (head.status === 404) await ok(t, { method: "PUT" });
	else if (head.status >= 300) throw new S3Error(head.status, `HTTP ${head.status}`, `Bucket check failed with status ${head.status}`);
}

/* Query-string signed URL so the browser talks to the bucket directly (uploads skip the API body limit). */
export function s3Presign(t: S3Target, method: "GET" | "PUT", key: string, expires = 900, extra: Record<string, string> = {}) {
	const url = new URL(t.endpoint);
	const path = objectPath(t, key);
	const { amzDate, date } = stamp();
	const scope = `${date}/${t.region}/s3/aws4_request`;
	const query: Record<string, string> = {
		"X-Amz-Algorithm": "AWS4-HMAC-SHA256",
		"X-Amz-Credential": `${t.accessKey}/${scope}`,
		"X-Amz-Date": amzDate,
		"X-Amz-Expires": String(expires),
		"X-Amz-SignedHeaders": "host",
		...extra,
	};
	const canonical = [method, path, canonicalQuery(query), `host:${url.host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
	const sig = signature(t, date, ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n"));
	return `${url.protocol}//${url.host}${path}?${canonicalQuery(query)}&X-Amz-Signature=${sig}`;
}
