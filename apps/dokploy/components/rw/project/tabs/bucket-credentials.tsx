import { Check, Copy, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { api } from "@/utils/api";
import { cx } from "../../lib";
import { Tabs, useCopy } from "../../ui";
import type { TabProps } from ".";

const MASK = "••••••••••••••••";

function CopyBtn({ text, label }: { text: string; label: string }) {
	const copy = useCopy();
	const [done, setDone] = useState(false);
	return (
		<button
			type="button"
			className="icon-btn sm"
			aria-label={label}
			onClick={async () => {
				await copy(text);
				setDone(true);
				setTimeout(() => setDone(false), 1200);
			}}
		>
			{done ? <Check className="lucide" /> : <Copy className="lucide" />}
		</button>
	);
}

function KvRow({ k, v, secret }: { k: string; v: string; secret?: boolean }) {
	const [shown, setShown] = useState(false);
	const masked = secret && !shown;
	return (
		<div className="rwx-kv-row">
			<span className="k">{k}</span>
			<span className={cx("v", masked && "mask")} title={masked ? undefined : v}>{masked ? MASK : v}</span>
			<span className="acts">
				{secret && (
					<button type="button" className="icon-btn sm" aria-label={shown ? "Hide value" : "Show value"} onClick={() => setShown((x) => !x)}>
						{shown ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
					</button>
				)}
				<CopyBtn text={v} label={`Copy ${k}`} />
			</span>
		</div>
	);
}

type Snip = "env" | "aws" | "bun";

export function BucketCredentialsTab({ service: s }: TabProps) {
	const info = api.rw.bucketInfo.useQuery({ composeId: s.id });
	const [snip, setSnip] = useState<Snip>("env");
	const d = info.data;
	if (!d) return <div className="skeleton" style={{ height: 260 }} />;
	const endpoint = d.endpoint ?? "";
	const vars: [string, string, boolean?][] = [
		["BUCKET", d.bucket],
		["ENDPOINT", endpoint],
		["REGION", d.region],
		["ACCESS_KEY_ID", d.accessKeyId, true],
		["SECRET_ACCESS_KEY", d.secretAccessKey, true],
	];
	const env = vars.map(([k, v]) => `${k}=${v}`).join("\n");
	const snippets: Record<Snip, { shown: string; real: string }> = {
		env: { shown: vars.map(([k, v, sec]) => `${k}=${sec ? MASK : v}`).join("\n"), real: env },
		aws: {
			shown: `AWS_ACCESS_KEY_ID=${MASK} AWS_SECRET_ACCESS_KEY=${MASK} \\\n  aws s3 ls s3://${d.bucket} --endpoint-url ${endpoint} --region ${d.region}`,
			real: `AWS_ACCESS_KEY_ID=${d.accessKeyId} AWS_SECRET_ACCESS_KEY=${d.secretAccessKey} \\\n  aws s3 ls s3://${d.bucket} --endpoint-url ${endpoint} --region ${d.region}`,
		},
		bun: {
			shown: `import { S3Client } from "bun";\n\nconst bucket = new S3Client({\n  bucket: process.env.BUCKET,\n  endpoint: process.env.ENDPOINT,\n  region: process.env.REGION,\n  accessKeyId: process.env.ACCESS_KEY_ID,\n  secretAccessKey: process.env.SECRET_ACCESS_KEY,\n});\n\nawait bucket.write("hello.txt", "Hello world!");`,
			real: "",
		},
	};
	snippets.bun.real = snippets.bun.shown;

	return (
		<div className="rwx-creds">
			<section>
				<h2>Credentials</h2>
				<p className="desc">S3-compatible credentials for this bucket. Use them from any S3 client with path-style addressing.</p>
				<div className="rwx-kv">
					{vars.map(([k, v, sec]) => (
						<KvRow key={k} k={k} v={v} secret={sec} />
					))}
				</div>
			</section>
			<section>
				<h2>Connect</h2>
				<p className="desc">Copy the variables into a service, or connect from your machine.</p>
				<Tabs
					className="rwx-snip-tabs"
					small
					layoutId="rwx-bucket-snip"
					value={snip}
					onChange={setSnip}
					items={[
						{ key: "env", label: "Variables" },
						{ key: "aws", label: "AWS CLI" },
						{ key: "bun", label: "Bun" },
					]}
				/>
				<pre className="rwx-code">
					{snippets[snip].shown}
					<span className="copy"><CopyBtn text={snippets[snip].real} label="Copy snippet" /></span>
				</pre>
			</section>
		</div>
	);
}
