import { StreamLanguage } from "@codemirror/language";
import { typescript } from "@codemirror/legacy-modes/mode/javascript";
import { search, searchKeymap } from "@codemirror/search";
import { EditorView, keymap } from "@codemirror/view";
import { githubDark } from "@uiw/codemirror-theme-github";
import CodeMirror from "@uiw/react-codemirror";

const extensions = [
	StreamLanguage.define(typescript),
	search({ top: true }),
	keymap.of(searchKeymap),
	EditorView.theme({ ".cm-content": { padding: "14px 0 48px" } }, { dark: true }),
	// The staged-changes bar deploys on a window-level Shift+Enter; inside the editor it is just a newline.
	EditorView.domEventHandlers({
		keydown: (e) => {
			if (e.key === "Enter" && e.shiftKey) e.stopPropagation();
			return false;
		},
	}),
];

export default function SourceEditor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
	return (
		<CodeMirror
			value={value}
			onChange={onChange}
			theme={githubDark}
			height="100%"
			style={{ height: "100%" }}
			extensions={extensions}
			basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, highlightActiveLineGutter: true, autocompletion: false }}
			aria-label="Function source code"
		/>
	);
}
