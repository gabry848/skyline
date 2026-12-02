import { OpsError } from "@skyline/server/skyline/ops";
import { Command, CommanderError } from "commander";
import { registerCommands } from "./commands";
import { CLI_VERSION } from "./http";
import { red } from "./output";

const program = new Command("skyline")
	.description("Deploy and manage Skyline projects from the terminal")
	.version(CLI_VERSION, "-V, --version")
	.option("--json", "machine-readable output (NDJSON for streams)")
	.option("-y, --yes", "skip confirmation prompts")
	.enablePositionalOptions()
	.showHelpAfterError()
	.exitOverride();

registerCommands(program);

// Railway takes --json and -y after the subcommand too; positional options (needed by `run`) would not.
const addCommonOptions = (cmd: Command) => {
	for (const sub of cmd.commands) {
		if (!sub.options.some((o) => o.long === "--json")) sub.option("--json", "machine-readable output (NDJSON for streams)");
		if (!sub.options.some((o) => o.long === "--yes")) sub.option("-y, --yes", "skip confirmation prompts");
		addCommonOptions(sub);
	}
};
addCommonOptions(program);

const json = process.argv.includes("--json");

program.parseAsync(process.argv).catch((e: unknown) => {
	if (e instanceof CommanderError) {
		process.exitCode = e.exitCode;
		return;
	}
	const message = e instanceof Error ? e.message : String(e);
	if (json) process.stdout.write(`${JSON.stringify({ error: message })}\n`);
	else process.stderr.write(`${red("Error:")} ${message}\n`);
	if (!(e instanceof OpsError) && process.env.SKYLINE_DEBUG && e instanceof Error) process.stderr.write(`${e.stack}\n`);
	process.exitCode = 1;
});
