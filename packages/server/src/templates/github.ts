import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { providerFetch } from "@skyline/server/services/logs-and-metrics/provider-fetch";
import { parse } from "toml";

// Skyline ships its own curated copy of the catalog (apps/dokploy/public/templates); a custom
// baseUrl still loads a remote catalog in the same format.
const LOCAL_TEMPLATES_DIR =
	process.env.SKYLINE_TEMPLATES_DIR || join(process.cwd(), "public", "templates");

const SAFE_ID = /^[a-z0-9][a-z0-9._-]*$/i;
const localFile = (...parts: string[]) => {
	if (parts.slice(0, -1).some((p) => !SAFE_ID.test(p)) || !SAFE_ID.test(parts.at(-1)!)) {
		throw new Error("Invalid template path");
	}
	return join(LOCAL_TEMPLATES_DIR, ...parts);
};

/**
 * Complete template interface that includes both metadata and configuration
 */
export interface CompleteTemplate {
	metadata: {
		id: string;
		name: string;
		description: string;
		tags: string[];
		version: string;
		logo: string;
		links: {
			github: string;
			website?: string;
			docs?: string;
		};
	};
	variables: {
		[key: string]: string;
	};
	config: {
		isolated?: boolean;
		domains: Array<{
			serviceName: string;
			port: number;
			path?: string;
			host?: string;
		}>;
		env: Record<string, string>;
		mounts?: Array<{
			filePath: string;
			content: string;
		}>;
	};
}

interface TemplateMetadata {
	id: string;
	name: string;
	description: string;
	version: string;
	logo: string;
	links: {
		github: string;
		website?: string;
		docs?: string;
	};
	tags: string[];
}

/**
 * Fetches the list of available templates from meta.json
 */
export async function fetchTemplatesList(
	baseUrl?: string,
): Promise<TemplateMetadata[]> {
	let templates: TemplateMetadata[];
	if (!baseUrl) {
		templates = JSON.parse(await readFile(localFile("meta.json"), "utf8"));
	} else {
		const response = await providerFetch(`${baseUrl}/meta.json`, {
			signal: AbortSignal.timeout(10000),
		});
		if (!response.ok) {
			throw new Error(`Failed to fetch templates: ${response.statusText}`);
		}
		templates = (await response.json()) as TemplateMetadata[];
	}
	return templates.map((template) => ({
		id: template.id,
		name: template.name,
		description: template.description,
		version: template.version,
		logo: template.logo,
		links: template.links,
		tags: template.tags,
	}));
}

const LOGO_MIME_TYPES: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	svg: "image/svg+xml",
	webp: "image/webp",
	gif: "image/gif",
};

export async function fetchTemplateLogo(
	templateId: string,
	baseUrl?: string,
): Promise<string | null> {
	try {
		const templates = await fetchTemplatesList(baseUrl);
		const template = templates.find((t) => t.id === templateId);
		if (!template?.logo) return null;

		if (!baseUrl) {
			const buffer = await readFile(localFile("blueprints", templateId, template.logo));
			const mimeType = LOGO_MIME_TYPES[template.logo.split(".").pop()?.toLowerCase() ?? ""];
			if (!mimeType || buffer.length === 0 || buffer.length > 1.5 * 1024 * 1024) return null;
			return `data:${mimeType};base64,${buffer.toString("base64")}`;
		}

		const response = await providerFetch(
			`${baseUrl}/blueprints/${templateId}/${template.logo}`,
			{ signal: AbortSignal.timeout(10000) },
		);
		if (!response.ok) return null;

		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.length === 0) return null;

		const contentType = response.headers.get("content-type")?.split(";")[0];
		const extension = template.logo.split(".").pop()?.toLowerCase() ?? "";
		const mimeType = contentType?.startsWith("image/")
			? contentType
			: LOGO_MIME_TYPES[extension];
		if (!mimeType) return null;

		const dataUrl = `data:${mimeType};base64,${buffer.toString("base64")}`;
		if (dataUrl.length > 2 * 1024 * 1024) return null;

		return dataUrl;
	} catch {
		return null;
	}
}

/**
 * Fetches a specific template's files
 */
export async function fetchTemplateFiles(
	templateId: string,
	baseUrl?: string,
): Promise<{ config: CompleteTemplate; dockerCompose: string }> {
	if (!baseUrl) {
		const [templateToml, dockerCompose] = await Promise.all([
			readFile(localFile("blueprints", templateId, "template.toml"), "utf8"),
			readFile(localFile("blueprints", templateId, "docker-compose.yml"), "utf8"),
		]).catch(() => {
			throw new Error("Template files not found");
		});
		return { config: parse(templateToml) as CompleteTemplate, dockerCompose };
	}
	const timeout = AbortSignal.timeout(10000);
	const [templateYmlResponse, dockerComposeResponse] = await Promise.all([
		providerFetch(`${baseUrl}/blueprints/${templateId}/template.toml`, {
			signal: timeout,
		}),
		providerFetch(`${baseUrl}/blueprints/${templateId}/docker-compose.yml`, {
			signal: timeout,
		}),
	]);

	if (!templateYmlResponse.ok || !dockerComposeResponse.ok) {
		throw new Error("Template files not found");
	}

	const [templateYml, dockerCompose] = await Promise.all([
		templateYmlResponse.text(),
		dockerComposeResponse.text(),
	]);

	const config = parse(templateYml) as CompleteTemplate;

	return { config, dockerCompose };
}
