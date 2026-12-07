import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quote } from "shell-quote";

// Linux caps every argv string at 128 KiB (MAX_ARG_STRLEN) and `sh -c` receives the whole command as one, so a
// step that inlines a large file (a raw compose goes in as base64) failed with "spawn E2BIG" from about 98 KB.
export const MAX_INLINE_COMMAND_BYTES = 64 * 1024;

export const isLongCommand = (command: string) =>
	Buffer.byteLength(command, "utf8") > MAX_INLINE_COMMAND_BYTES;

/**
 * Writes a long command to a private temporary file. The returned `command` sources it, so the shell that
 * would have run the text with `-c` runs it the same way.
 */
export const writeCommandFile = async (command: string) => {
	const dir = await mkdtemp(join(tmpdir(), "skyline-cmd-"));
	const cleanup = () => rm(dir, { recursive: true, force: true });
	const file = join(dir, "command.sh");
	try {
		await writeFile(file, command, { mode: 0o600 });
	} catch (error) {
		await cleanup();
		throw error;
	}
	return { command: `. ${quote([file])}`, cleanup };
};

/**
 * Over SSH the command travels in the exec request and the remote shell gets it as one `-c` argument.
 * This runner reads the real command from stdin instead and runs it with the user's shell from a temporary
 * file. stdin is already at EOF while it runs.
 */
export const REMOTE_STDIN_RUNNER =
	'f=$(mktemp) || exit 1; cat > "$f" || { rm -f "$f"; exit 1; }; "${SHELL:-/bin/sh}" "$f"; rc=$?; rm -f "$f"; exit $rc';
