import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { Dialog, DialogHead, Switch, useCopy } from "@/components/rw/ui";

export function TextField({
	label,
	value,
	onChange,
	placeholder,
	help,
	type = "text",
	mono,
	wide,
	readOnly,
	min,
	max,
}: {
	label: string;
	value: string;
	onChange?: (v: string) => void;
	placeholder?: string;
	help?: ReactNode;
	type?: "text" | "password" | "number" | "email" | "url";
	mono?: boolean;
	wide?: boolean;
	readOnly?: boolean;
	min?: number;
	max?: number;
}) {
	const id = useId();
	return (
		<div className={cx("rwx-field", wide && "wide")}>
			<label className="field-label" htmlFor={id}>
				{label}
			</label>
			<input
				id={id}
				className={cx("input sm", mono && "mono")}
				type={type}
				value={value}
				placeholder={placeholder}
				readOnly={readOnly}
				min={min}
				max={max}
				onChange={(e) => onChange?.(e.target.value)}
				autoComplete={type === "password" ? "new-password" : "off"}
				spellCheck={false}
			/>
			{help && <p className="help">{help}</p>}
		</div>
	);
}

export function CopyField({
	label,
	value,
	help,
}: {
	label: string;
	value: string;
	help?: ReactNode;
}) {
	const id = useId();
	const copy = useCopy();
	return (
		<div className="rwx-field wide">
			<label className="field-label" htmlFor={id}>
				{label}
			</label>
			<div className="rwsp-copy">
				<input
					id={id}
					className="input sm mono"
					readOnly
					value={value}
					onFocus={(e) => e.target.select()}
				/>
				<button
					type="button"
					className="btn"
					aria-label={`Copy ${label}`}
					onClick={() => {
						void copy(value);
						toast.success("Copied to clipboard");
					}}
				>
					<Copy className="lucide" />
				</button>
			</div>
			{help && <p className="help">{help}</p>}
		</div>
	);
}

export function SwitchField({
	label,
	sub,
	on,
	onChange,
}: {
	label: string;
	sub?: ReactNode;
	on: boolean;
	onChange: (v: boolean) => void;
}) {
	return (
		<div className="rwsp-switch wide">
			<span>
				{label}
				{sub && <span className="s">{sub}</span>}
			</span>
			<Switch on={on} onChange={onChange} label={label} />
		</div>
	);
}

export function ConfirmDialog({
	open,
	title,
	text,
	action,
	onClose,
	onConfirm,
}: {
	open: boolean;
	title: string;
	text: ReactNode;
	action: string;
	onClose: () => void;
	onConfirm: () => Promise<unknown>;
}) {
	const [busy, setBusy] = useState(false);
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title={title} danger onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: 0, fontSize: 14 }}>
					{text}
				</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn danger"
					disabled={busy}
					onClick={async () => {
						setBusy(true);
						try {
							await onConfirm();
						} finally {
							setBusy(false);
						}
					}}
				>
					{action}
				</button>
			</div>
		</Dialog>
	);
}

/* Keeps showing what a dialog was opened with while its exit animation plays. */
export function useHeld<T>(value: T, open: boolean): T {
	const [held, setHeld] = useState(value);
	useEffect(() => {
		if (open) setHeld(value);
	}, [open, value]);
	return open ? value : held;
}

export const errMsg = (e: unknown) =>
	e instanceof Error ? e.message : String(e);

export const isUrl = (v: string) => {
	try {
		const u = new URL(v);
		return u.protocol === "http:" || u.protocol === "https:";
	} catch {
		return false;
	}
};

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export function Advanced({ open, children }: { open: boolean; children: ReactNode }) {
	const [on, setOn] = useState(open);
	return (
		<div className="rwsp-adv">
			<button type="button" className="rwsp-adv-btn" aria-expanded={on} onClick={() => setOn((v) => !v)}>
				{on ? <ChevronDown className="lucide" /> : <ChevronRight className="lucide" />}
				Advanced
			</button>
			{on && children}
		</div>
	);
}
