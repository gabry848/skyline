import { Plus, X } from "lucide-react";
import { useId } from "react";
import { PRODUCT_NAME, type RouterOutputs } from "@/components/rw/lib";
import { api } from "@/utils/api";
import {
	isEmail,
	isUrl,
	SwitchField,
	TextField,
} from "../workspace/settings-form";

export type Channel = RouterOutputs["notification"]["all"][number];
export type ChType = Channel["notificationType"];
export type Header = { k: string; v: string };
export type Values = Record<string, string | boolean | Header[]>;

type Base = { key: string; label: string; help?: string; wide?: boolean };
type Field =
	| (Base & {
			kind: "text" | "secret";
			placeholder?: string;
			optional?: boolean;
			omitEmpty?: boolean;
			check?: "url" | "email";
			def?: string;
	  })
	| (Base & {
			kind: "number";
			min: number;
			max: number;
			def: number;
			when?: (v: Values) => boolean;
	  })
	| (Base & { kind: "emails"; placeholder?: string })
	| (Base & { kind: "bool"; sub: string; def: boolean })
	| (Base & { kind: "select"; options: [number, string][]; def: number })
	| (Base & { kind: "headers" });

const decoration: Field = {
	key: "decoration",
	label: "Decorate messages",
	sub: "Prefix each message with an emoji for its event.",
	kind: "bool",
	def: true,
	wide: true,
};
const recipients: Field = {
	key: "toAddresses",
	label: "To",
	kind: "emails",
	placeholder: "ops@example.com, me@example.com",
	help: "One or more addresses, separated by commas.",
	wide: true,
};
const emergency = (v: Values) => v.priority === "2";

export const PROVIDERS: Record<ChType, { label: string; fields: Field[] }> = {
	discord: {
		label: "Discord",
		fields: [
			{
				key: "webhookUrl",
				label: "Webhook URL",
				kind: "secret",
				check: "url",
				placeholder: "https://discord.com/api/webhooks/…",
				wide: true,
			},
			decoration,
		],
	},
	slack: {
		label: "Slack",
		fields: [
			{
				key: "webhookUrl",
				label: "Webhook URL",
				kind: "secret",
				check: "url",
				placeholder: "https://hooks.slack.com/services/…",
				wide: true,
			},
			{
				key: "channel",
				label: "Channel (optional)",
				kind: "text",
				optional: true,
				placeholder: "#deploys",
			},
		],
	},
	telegram: {
		label: "Telegram",
		fields: [
			{
				key: "botToken",
				label: "Bot token",
				kind: "secret",
				placeholder: "123456:ABC…",
			},
			{
				key: "chatId",
				label: "Chat ID",
				kind: "text",
				placeholder: "-1001234567890",
			},
			{
				key: "messageThreadId",
				label: "Topic ID (optional)",
				kind: "text",
				optional: true,
				placeholder: "11",
				help: "Posts into one topic of a group with topics.",
			},
		],
	},
	email: {
		label: "Email (SMTP)",
		fields: [
			{
				key: "smtpServer",
				label: "SMTP server",
				kind: "text",
				placeholder: "smtp.example.com",
			},
			{
				key: "smtpPort",
				label: "Port",
				kind: "number",
				min: 1,
				max: 65535,
				def: 587,
			},
			{ key: "username", label: "Username", kind: "text" },
			{ key: "password", label: "Password", kind: "secret" },
			{
				key: "fromAddress",
				label: "From",
				kind: "text",
				check: "email",
				placeholder: "skyline@example.com",
				wide: true,
			},
			recipients,
		],
	},
	resend: {
		label: "Resend",
		fields: [
			{ key: "apiKey", label: "API key", kind: "secret", placeholder: "re_…" },
			{
				key: "fromAddress",
				label: "From",
				kind: "text",
				check: "email",
				placeholder: "skyline@example.com",
				help: "An address on a domain verified in Resend.",
			},
			recipients,
		],
	},
	teams: {
		label: "Teams",
		fields: [
			{
				key: "webhookUrl",
				label: "Webhook URL",
				kind: "secret",
				check: "url",
				placeholder: "https://…webhook.office.com/…",
				help: "The incoming webhook URL of a Teams channel.",
				wide: true,
			},
		],
	},
	mattermost: {
		label: "Mattermost",
		fields: [
			{
				key: "webhookUrl",
				label: "Webhook URL",
				kind: "secret",
				check: "url",
				placeholder: "https://mattermost.example.com/hooks/…",
				wide: true,
			},
			{
				key: "channel",
				label: "Channel (optional)",
				kind: "text",
				optional: true,
				omitEmpty: true,
				placeholder: "deployments",
				help: "Without the #. Defaults to the webhook's channel.",
			},
			{
				key: "username",
				label: "Display name (optional)",
				kind: "text",
				optional: true,
				omitEmpty: true,
				placeholder: PRODUCT_NAME,
			},
		],
	},
	ntfy: {
		label: "ntfy",
		fields: [
			{
				key: "serverUrl",
				label: "Server URL",
				kind: "text",
				check: "url",
				def: "https://ntfy.sh",
			},
			{
				key: "topic",
				label: "Topic",
				kind: "text",
				placeholder: "deployments",
			},
			{
				key: "accessToken",
				label: "Access token (optional)",
				kind: "secret",
				optional: true,
				help: "Leave blank for public topics.",
			},
			{
				key: "priority",
				label: "Priority",
				kind: "number",
				min: 1,
				max: 5,
				def: 3,
				help: "1 (min) to 5 (max).",
			},
		],
	},
	gotify: {
		label: "Gotify",
		fields: [
			{
				key: "serverUrl",
				label: "Server URL",
				kind: "text",
				check: "url",
				placeholder: "https://gotify.example.com",
			},
			{ key: "appToken", label: "App token", kind: "secret" },
			{
				key: "priority",
				label: "Priority",
				kind: "number",
				min: 1,
				max: 10,
				def: 5,
				help: "1 to 10.",
			},
			decoration,
		],
	},
	pushover: {
		label: "Pushover",
		fields: [
			{ key: "userKey", label: "User key", kind: "secret" },
			{ key: "apiToken", label: "API token", kind: "secret" },
			{
				key: "priority",
				label: "Priority",
				kind: "select",
				def: 0,
				wide: true,
				options: [
					[-2, "Lowest: no alert"],
					[-1, "Low: quiet"],
					[0, "Normal"],
					[1, "High: bypasses quiet hours"],
					[2, "Emergency: repeats until acknowledged"],
				],
			},
			{
				key: "retry",
				label: "Retry every (seconds)",
				kind: "number",
				min: 30,
				max: 10800,
				def: 60,
				when: emergency,
				help: "At least 30.",
			},
			{
				key: "expire",
				label: "Stop after (seconds)",
				kind: "number",
				min: 1,
				max: 10800,
				def: 3600,
				when: emergency,
				help: "At most 10800 (3 hours).",
			},
		],
	},
	lark: {
		label: "Lark",
		fields: [
			{
				key: "webhookUrl",
				label: "Webhook URL",
				kind: "secret",
				check: "url",
				placeholder: "https://open.larksuite.com/open-apis/bot/v2/hook/…",
				wide: true,
			},
		],
	},
	custom: {
		label: "Webhook",
		fields: [
			{
				key: "endpoint",
				label: "Endpoint URL",
				kind: "text",
				check: "url",
				placeholder: "https://api.example.com/hooks/skyline",
				help: `${PRODUCT_NAME} POSTs a JSON body describing the event.`,
				wide: true,
			},
			{
				key: "headers",
				label: "Headers (optional)",
				kind: "headers",
				wide: true,
			},
		],
	},
};

export const CHANNEL_TYPES = Object.keys(PROVIDERS) as ChType[];

const visible = (f: Field, v: Values) => !("when" in f && f.when && !f.when(v));

export function defaults(t: ChType): Values {
	return Object.fromEntries(
		PROVIDERS[t].fields.map((f) => [
			f.key,
			f.kind === "bool"
				? f.def
				: f.kind === "headers"
					? []
					: f.kind === "number" || f.kind === "select"
						? String(f.def)
						: f.kind === "emails"
							? ""
							: (f.def ?? ""),
		]),
	);
}

export function fromChannel(n: Channel): Values {
	const row = (n[n.notificationType] ?? {}) as Record<string, unknown>;
	const v = defaults(n.notificationType);
	for (const f of PROVIDERS[n.notificationType].fields) {
		const x = row[f.key];
		if (x === null || x === undefined) continue;
		if (f.kind === "bool") v[f.key] = !!x;
		else if (f.kind === "emails")
			v[f.key] = Array.isArray(x) ? x.join(", ") : String(x);
		else if (f.kind === "headers")
			v[f.key] = Object.entries(x as Record<string, string>).map(
				([k, val]) => ({ k, v: String(val) }),
			);
		else v[f.key] = String(x);
	}
	return v;
}

const str = (v: Values, k: string) => String(v[k] ?? "").trim();
const emailsOf = (s: string) => s.split(/[\s,;]+/).filter(Boolean);

export function toPayload(t: ChType, v: Values): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of PROVIDERS[t].fields) {
		if (f.kind === "bool") out[f.key] = !!v[f.key];
		else if (f.kind === "emails") out[f.key] = emailsOf(str(v, f.key));
		else if (f.kind === "headers")
			out[f.key] = Object.fromEntries(
				((v[f.key] as Header[]) ?? [])
					.filter((h) => h.k.trim())
					.map((h) => [h.k.trim(), h.v]),
			);
		else if (f.kind === "number" || f.kind === "select")
			out[f.key] = visible(f, v) ? Number(str(v, f.key)) : null;
		else {
			const s = str(v, f.key);
			out[f.key] = !s && f.omitEmpty ? undefined : s;
		}
	}
	return out;
}

export function problem(t: ChType, v: Values): string | null {
	for (const f of PROVIDERS[t].fields) {
		if (!visible(f, v)) continue;
		const s = str(v, f.key);
		const name = f.label.replace(/ \(optional\)$/, "");
		if (f.kind === "text" || f.kind === "secret") {
			if (!s) {
				if (!f.optional) return `${name} is required`;
				continue;
			}
			if (f.check === "url" && !isUrl(s))
				return `${name} must be an http(s) URL`;
			if (f.check === "email" && !isEmail(s))
				return `${name} must be an email address`;
		} else if (f.kind === "number") {
			const n = Number(s);
			if (!s || !Number.isInteger(n) || n < f.min || n > f.max)
				return `${name} must be a whole number from ${f.min} to ${f.max}`;
		} else if (f.kind === "emails") {
			const list = emailsOf(s);
			if (!list.length) return "Add at least one recipient";
			const bad = list.find((e) => !isEmail(e));
			if (bad) return `${bad} is not an email address`;
		}
	}
	return null;
}

type Call = (input: Record<string, unknown>) => Promise<unknown>;
const cap = (t: ChType) => t.charAt(0).toUpperCase() + t.slice(1);

/* The engine has one create/update/test procedure per provider (createSlack, testSlackConnection…). */
export function useChannelApi() {
	const utils = api.useUtils();
	const n = utils.client.notification as unknown as Record<
		string,
		{ mutate: Call }
	>;
	const run = (name: string, input: Record<string, unknown>) =>
		n[name]!.mutate(input);
	return {
		create: (t: ChType, input: Record<string, unknown>) =>
			run(`create${cap(t)}`, input),
		update: (t: ChType, input: Record<string, unknown>) =>
			run(`update${cap(t)}`, input),
		test: (t: ChType, v: Values) =>
			run(`test${cap(t)}Connection`, toPayload(t, v)),
	};
}

export function ChannelFields({
	type,
	values,
	onChange,
}: {
	type: ChType;
	values: Values;
	onChange: (v: Values) => void;
}) {
	const set = (k: string) => (x: string | boolean | Header[]) =>
		onChange({ ...values, [k]: x });
	return (
		<div className="rwsp-grid">
			{PROVIDERS[type].fields
				.filter((f) => visible(f, values))
				.map((f) => {
					if (f.kind === "bool")
						return (
							<SwitchField
								key={f.key}
								label={f.label}
								sub={f.sub}
								on={!!values[f.key]}
								onChange={set(f.key)}
							/>
						);
					if (f.kind === "headers")
						return (
							<HeadersField
								key={f.key}
								label={f.label}
								rows={(values[f.key] as Header[]) ?? []}
								onChange={set(f.key)}
							/>
						);
					if (f.kind === "select")
						return (
							<SelectField
								key={f.key}
								label={f.label}
								value={String(values[f.key] ?? f.def)}
								options={f.options}
								onChange={set(f.key)}
							/>
						);
					return (
						<TextField
							key={f.key}
							label={f.label}
							value={String(values[f.key] ?? "")}
							onChange={set(f.key)}
							type={
								f.kind === "secret"
									? "password"
									: f.kind === "number"
										? "number"
										: "text"
							}
							min={f.kind === "number" ? f.min : undefined}
							max={f.kind === "number" ? f.max : undefined}
							placeholder={"placeholder" in f ? f.placeholder : undefined}
							help={f.help}
							wide={f.wide}
							mono={f.kind === "secret" || ("check" in f && f.check === "url")}
						/>
					);
				})}
		</div>
	);
}

function SelectField({
	label,
	value,
	options,
	onChange,
}: {
	label: string;
	value: string;
	options: [number, string][];
	onChange: (v: string) => void;
}) {
	const id = useId();
	return (
		<div className="rwx-field wide">
			<label className="field-label" htmlFor={id}>
				{label}
			</label>
			<select
				id={id}
				className="input sm"
				value={value}
				onChange={(e) => onChange(e.target.value)}
			>
				{options.map(([n, l]) => (
					<option key={n} value={n}>
						{n} · {l}
					</option>
				))}
			</select>
		</div>
	);
}

function HeadersField({
	label,
	rows,
	onChange,
}: {
	label: string;
	rows: Header[];
	onChange: (v: Header[]) => void;
}) {
	const put = (i: number, h: Partial<Header>) =>
		onChange(rows.map((r, j) => (j === i ? { ...r, ...h } : r)));
	return (
		<div className="rwx-field wide">
			<span className="field-label">{label}</span>
			{rows.map((r, i) => (
				<div key={i} className="rwsp-kv">
					<input
						className="input sm mono"
						aria-label={`Header ${i + 1} name`}
						placeholder="Authorization"
						value={r.k}
						onChange={(e) => put(i, { k: e.target.value })}
						autoComplete="off"
						spellCheck={false}
					/>
					<input
						className="input sm mono"
						aria-label={`Header ${i + 1} value`}
						type="password"
						placeholder="Bearer …"
						value={r.v}
						onChange={(e) => put(i, { v: e.target.value })}
						autoComplete="new-password"
						spellCheck={false}
					/>
					<button
						type="button"
						className="icon-btn sm"
						aria-label="Remove header"
						onClick={() => onChange(rows.filter((_, j) => j !== i))}
					>
						<X className="lucide" />
					</button>
				</div>
			))}
			<div>
				<button
					type="button"
					className="btn sm"
					onClick={() => onChange([...rows, { k: "", v: "" }])}
				>
					<Plus className="lucide" />
					Add header
				</button>
			</div>
		</div>
	);
}
