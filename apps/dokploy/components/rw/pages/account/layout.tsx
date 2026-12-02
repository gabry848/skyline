import { Bell, ChevronDown, Key, Lock, Plug, Terminal, User } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { cx, SPRING } from "@/components/rw/lib";

export type AccountSection = "" | "notifications" | "tokens" | "connected-apps" | "ssh-keys" | "security";

const NAV: [AccountSection, string, typeof User][] = [
	["", "Account", User],
	["notifications", "Notifications", Bell],
	["tokens", "Tokens", Key],
	["connected-apps", "Connected apps", Plug],
	["ssh-keys", "SSH", Terminal],
	["security", "Security", Lock],
];

export function AccountLayout({ section, wide, children }: { section: AccountSection; wide?: boolean; children: ReactNode }) {
	return (
		<main className={cx("rwac-acct", wide && "wide")}>
			<aside className="rwac-side">
				<h2>Account</h2>
				<nav className="rwac-nav" aria-label="Account settings">
					{NAV.map(([k, label, Icon]) => (
						<Link key={k} href={`/account${k ? `/${k}` : ""}`} className={cx(section === k && "active")} aria-current={section === k ? "page" : undefined}>
							{section === k && <motion.span layoutId="rwac-nav-ind" className="ind" transition={SPRING.tab} />}
							<Icon className="lucide" />
							<span>{label}</span>
						</Link>
					))}
				</nav>
			</aside>
			<div className="rwac-main">{children}</div>
		</main>
	);
}

export function AccountTitle({ children }: { children: ReactNode }) {
	return (
		<>
			<h1>{children}</h1>
			<div className="rwac-rule" />
		</>
	);
}

export function Select({ value, onChange, options, label, style }: { value: string; onChange: (v: string) => void; options: [string, string][]; label: string; style?: CSSProperties }) {
	return (
		<div className="rwac-sel" style={style}>
			<select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
				{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
			</select>
			<ChevronDown className="lucide" />
		</div>
	);
}
