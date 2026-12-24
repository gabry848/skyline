import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A certificate authority for tests, made with the openssl command. */
export async function createTestCa() {
	const dir = await mkdtemp(path.join(tmpdir(), "test-ca-"));
	const read = (name: string) => readFile(path.join(dir, name), "utf8");
	const write = (name: string, content: string | Buffer) => writeFile(path.join(dir, name), content);
	const openssl = (...args: string[]) => run("openssl", args, { cwd: dir });
	await openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/O=Test CA/CN=Test CA");
	const pem = await read("ca.pem");

	const requestFor = async (host: string) => {
		await openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", `${host}.key`, "-out", `${host}.csr`, "-subj", `/CN=${host}`);
		await write(`${host}.ext`, `subjectAltName=DNS:${host}\n`);
		return { key: await read(`${host}.key`), csr: await read(`${host}.csr`) };
	};

	/** Signs a certificate request for the host. The certificate comes with its chain. */
	const sign = async (host: string, csr: string | Buffer) => {
		await write(`${host}.csr`, csr);
		await write(`${host}.ext`, `subjectAltName=DNS:${host}\n`);
		const format = typeof csr === "string" ? "PEM" : "DER";
		await openssl("x509", "-req", "-inform", format, "-in", `${host}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", `${randomInt(2 ** 40)}`, "-days", "1", "-extfile", `${host}.ext`, "-out", `${host}.pem`);
		return `${await read(`${host}.pem`)}${pem}`;
	};

	return {
		pem,
		sign,
		issue: async (host: string) => {
			const { key, csr } = await requestFor(host);
			return { key, cert: await sign(host, csr) };
		},
		issueExpired: async (host: string) => {
			const { key } = await requestFor(host);
			await write("ca.cnf", "[ca]\ndefault_ca=test\n[test]\ndatabase=index\nserial=serial\nnew_certs_dir=.\ndefault_md=sha256\npolicy=any\n[any]\ncommonName=supplied\n");
			await write("index", "");
			await write("serial", "01\n");
			await openssl("ca", "-batch", "-notext", "-config", "ca.cnf", "-cert", "ca.pem", "-keyfile", "ca.key", "-in", `${host}.csr`, "-startdate", "20200101000000Z", "-enddate", "20200401000000Z", "-extfile", `${host}.ext`, "-out", `${host}.pem`);
			return { key, cert: await read(`${host}.pem`) };
		},
		remove: () => rm(dir, { recursive: true, force: true }),
	};
}
