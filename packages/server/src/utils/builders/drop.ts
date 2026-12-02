import fs from "node:fs/promises";
import path, { join } from "node:path";
import { paths } from "@skyline/server/constants";
import type { Application } from "@skyline/server/services/application";
import { findServerById } from "@skyline/server/services/server";
import AdmZip from "adm-zip";
import { quote } from "shell-quote";
import { Client, type SFTPWrapper } from "ssh2";
import {
	recreateDirectory,
	recreateDirectoryRemote,
} from "../filesystem/directory";
import { execAsyncRemote } from "../process/execAsync";

/** Extracts the upload into the service's code directory; resolves with the files it wrote. */
export const unzipDrop = async (
	zipFile: File,
	application: Application,
): Promise<string[]> => {
	let sftp: SFTPWrapper | null = null;
	const files: string[] = [];

	try {
		const { appName } = application;
		// Use buildServerId if set, otherwise fall back to serverId
		// This ensures the code is extracted to the server where the build will run
		const targetServerId = application.buildServerId || application.serverId;
		const { APPLICATIONS_PATH } = paths(!!targetServerId);
		const outputPath = join(APPLICATIONS_PATH, appName, "code");
		if (targetServerId) {
			await recreateDirectoryRemote(outputPath, targetServerId);
		} else {
			await recreateDirectory(outputPath);
		}
		const arrayBuffer = await zipFile.arrayBuffer();
		const buffer = Buffer.from(arrayBuffer);

		const zip = new AdmZip(buffer);
		const zipEntries = zip
			.getEntries()
			.filter((entry) => !entry.entryName.startsWith("__MACOSX"));

		const rootEntries = zipEntries.filter(
			(entry) =>
				entry.entryName.split("/").length === 1 ||
				(entry.entryName.split("/").length === 2 &&
					entry.entryName.endsWith("/")),
		);

		const hasSingleRootFolder = !!(
			rootEntries.length === 1 && rootEntries[0]?.isDirectory
		);
		const rootFolderName = hasSingleRootFolder
			? rootEntries[0]?.entryName.split("/")[0]
			: "";

		if (targetServerId) {
			sftp = await getSFTPConnection(targetServerId);
		}
		for (const entry of zipEntries) {
			let filePath = entry.entryName;

			if (
				hasSingleRootFolder &&
				rootFolderName &&
				filePath.startsWith(`${rootFolderName}/`)
			) {
				filePath = filePath.slice(rootFolderName?.length + 1);
			}

			if (!filePath) continue;

			const fullPath = path.join(outputPath, filePath).replace(/\\/g, "/");
			const resolvedOutput = path.resolve(outputPath);
			const resolvedFull = path.resolve(fullPath);
			const withinOutput =
				resolvedFull === resolvedOutput ||
				resolvedFull.startsWith(resolvedOutput + path.sep);
			if (!withinOutput) {
				throw new Error(
					`Path traversal detected: resolved path escapes output directory: ${filePath}`,
				);
			}

			// Only control characters are refused: other names never reach a shell unquoted, and a git checkout can hold them too.
			const control = filePath.match(/\p{Cc}/u)?.[0];
			if (control) {
				throw new Error(
					`Unsupported file name ${JSON.stringify(filePath)}: it contains the control character U+${control.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`,
				);
			}

			if (isDangerousNode(entry)) {
				throw new Error(
					`Dangerous node entries are not allowed: ${entry.entryName}`,
				);
			}

			if (targetServerId) {
				if (!entry.isDirectory) {
					if (sftp === null) throw new Error("No SFTP connection available");
					try {
						const dirPath = path.dirname(fullPath);
						await execAsyncRemote(
							targetServerId,
							`mkdir -p ${quote([dirPath])}`,
						);
						await uploadFileToServer(sftp, entry.getData(), fullPath);
					} catch (err) {
						console.error(`Error uploading file ${fullPath}:`, err);
						throw err;
					}
				}
			} else {
				if (entry.isDirectory) {
					await fs.mkdir(fullPath, { recursive: true });
				} else {
					await fs.mkdir(path.dirname(fullPath), { recursive: true });
					await fs.writeFile(fullPath, entry.getData());
				}
			}
			if (!entry.isDirectory) files.push(path.relative(outputPath, fullPath));
		}
		return files;
	} catch (error) {
		console.error("Error processing ZIP file:", error);
		throw error;
	} finally {
		sftp?.end();
	}
};

/**
 * Railway builds with the Dockerfile when the source has one. Only a service that never deployed
 * and still has the default builder switches to it, so a service that already builds keeps its builder.
 */
export const uploadUsesDockerfile = (
	application: Pick<Application, "buildType" | "dockerfile"> & {
		deployments: unknown[];
	},
	files: string[],
	buildPath: string,
) =>
	application.buildType === "railpack" &&
	application.deployments.length === 0 &&
	files.includes(
		path.posix.join(
			buildPath.replace(/^\/+/, ""),
			application.dockerfile || "Dockerfile",
		),
	);

const getSFTPConnection = async (serverId: string): Promise<SFTPWrapper> => {
	const server = await findServerById(serverId);
	if (!server.sshKeyId) throw new Error("No SSH key available for this server");

	return new Promise((resolve, reject) => {
		const conn = new Client();
		conn
			.on("ready", () => {
				conn.sftp((err, sftp) => {
					if (err) return reject(err);
					resolve(sftp);
				});
			})
			.connect({
				host: server.ipAddress,
				port: server.port,
				username: server.username,
				privateKey: server.sshKey?.privateKey,
			});
	});
};

const uploadFileToServer = (
	sftp: SFTPWrapper,
	data: Buffer,
	remotePath: string,
): Promise<void> => {
	return new Promise((resolve, reject) => {
		sftp.writeFile(remotePath, data, (err) => {
			if (err) {
				console.error(`SFTP write error for ${remotePath}:`, err);
				return reject(err);
			}
			resolve();
		});
	});
};

function isDangerousNode(entry: AdmZip.IZipEntry) {
	const type = (entry.header.attr >> 16) & 0o170000;

	return (
		type === 0o120000 || // symlink
		type === 0o060000 || // block device
		type === 0o020000 || // char device
		type === 0o010000 // fifo/pipe
	);
}
