import { yaml } from "@codemirror/lang-yaml";
import { StreamLanguage } from "@codemirror/language";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { EditorView } from "@codemirror/view";
import { githubDark } from "@uiw/codemirror-theme-github";
import CodeMirror, { type Extension } from "@uiw/react-codemirror";

export type CodeLang = "yaml" | "ini" | "shell" | "plain";

const LANGS: Record<CodeLang, Extension[]> = {
	yaml: [yaml()],
	ini: [StreamLanguage.define(properties)],
	shell: [StreamLanguage.define(shell)],
	plain: [],
};

const base = [
	EditorView.theme({ ".cm-content": { padding: "14px 0 24px" } }, { dark: true }),
	// The staged-changes bar deploys on a window-level Shift+Enter; inside an editor it is just a newline.
	EditorView.domEventHandlers({
		keydown: (e) => {
			if (e.key === "Enter" && e.shiftKey) e.stopPropagation();
			return false;
		},
	}),
];

/* Guess the language from a file name, for the container file editor. */
export function langOf(path: string): CodeLang {
	const name = path.split("/").pop()?.toLowerCase() ?? "";
	if (/\.(ya?ml)$/.test(name)) return "yaml";
	if (/\.(ini|conf|cfg|properties|env|toml)$/.test(name) || name.startsWith(".env")) return "ini";
	if (/\.(sh|bash|zsh)$/.test(name)) return "shell";
	return "plain";
}

export default function CodeEditor({
	value,
	onChange,
	lang = "plain",
	readOnly = false,
	label,
}: {
	value: string;
	onChange?: (v: string) => void;
	lang?: CodeLang;
	readOnly?: boolean;
	label: string;
}) {
	return (
		<CodeMirror
			value={value}
			onChange={onChange}
			theme={githubDark}
			height="100%"
			style={{ height: "100%" }}
			readOnly={readOnly}
			editable={!readOnly}
			extensions={[...base, ...LANGS[lang]]}
			basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: !readOnly, highlightActiveLineGutter: !readOnly, autocompletion: false }}
			aria-label={label}
		/>
	);
}
