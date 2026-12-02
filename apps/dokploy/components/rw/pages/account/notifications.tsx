import {
	Archive,
	Check,
	CircleX,
	Database,
	EllipsisVertical,
	Gauge,
	HardDrive,
	Pencil,
	Plus,
	Rocket,
	RotateCcw,
	Send,
	Trash2,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { useAct } from "../workspace/common";
import { errMsg, useHeld } from "../workspace/settings-form";
import { AccountTitle } from "./layout";
import {
	CHANNEL_TYPES,
	type Channel,
	ChannelFields,
	type ChType,
	defaults,
	fromChannel,
	PROVIDERS,
	problem,
	toPayload,
	useChannelApi,
	type Values,
} from "./notification-channels";

const EVENTS = [
	["appDeploy", "App Deploy", Rocket, "green"],
	["appBuildError", "App Build Error", CircleX, "red"],
	["databaseBackup", "Database Backup", Database, "blue"],
	["volumeBackup", "Volume Backup", HardDrive, "blue"],
	["dokployBackup", "Skyline Backup", Archive, "blue"],
	["dokployRestart", "Skyline Restart", RotateCcw, ""],
	["dockerCleanup", "Docker Cleanup", Trash2, ""],
	["serverThreshold", "Server & Volume Alerts", Gauge, ""],
] as const;
type EventKey = (typeof EVENTS)[number][0];
type Events = Record<EventKey, boolean>;
const pickEvents = (n: Partial<Events>): Events =>
	Object.fromEntries(EVENTS.map(([k]) => [k, !!n[k]])) as Events;

export function AccountNotificationsPage() {
	const utils = api.useUtils();
	const channels = api.notification.all.useQuery(undefined, { retry: false });
	const remove = api.notification.remove.useMutation();
	const channelApi = useChannelApi();
	const act = useAct();
	const [editing, setEditing] = useState<Channel | null>(null);
	const [creating, setCreating] = useState(false);

	const test = async (n: Channel) => {
		const id = toast.loading(`Sending a test to ${n.name}…`);
		try {
			await channelApi.test(n.notificationType, fromChannel(n));
			toast.success("Test notification sent", { id });
		} catch (e) {
			toast.error(errMsg(e), { id });
		}
	};

	return (
		<>
			<AccountTitle>Notifications</AccountTitle>
			<section className="rwac-sec">
				<div className="row" style={{ justifyContent: "space-between" }}>
					<h2 className="rwac-h2">Notification Rules</h2>
					<button
						type="button"
						className="btn primary rwac-f16 rwac-h42"
						style={{ padding: "0 16px" }}
						onClick={() => setCreating(true)}
					>
						<Plus className="lucide" />
						Custom Rule
					</button>
				</div>
				<p className="rwac-desc">
					Each rule is a Skyline notification channel: the events it fires on
					and where it delivers them.
				</p>
				<div className="rwac-rules">
					{channels.isLoading && (
						<div className="rwac-nrule">
							<span className="muted">Loading…</span>
						</div>
					)}
					{channels.isError && (
						<div className="rwac-nrule">
							<span className="muted">{channels.error.message}</span>
						</div>
					)}
					{!channels.isLoading && !channels.data?.length && (
						<div className="rwac-empty-dash">
							No notification rules yet. Add one to get deploy, backup and
							server alerts.
						</div>
					)}
					{channels.data?.map((n) => {
						const on = EVENTS.filter(([k]) => n[k]);
						return (
							<div key={n.notificationId} className="rwac-nrule">
								<div className="grow">
									<div className="rwac-nrule-p">
										All Projects <span className="t">· {n.name}</span>
									</div>
									<div className="rwac-chips">
										{on.length ? (
											on.map(([k, l, Icon, c]) => (
												<span key={k} className={cx("rwac-chip", c)}>
													<Icon className="lucide" />
													{l}
												</span>
											))
										) : (
											<span className="rwac-chip dim">No events</span>
										)}
									</div>
								</div>
								<button
									type="button"
									className="btn rwac-sqbtn"
									aria-label="Edit"
									onClick={() => setEditing(n)}
								>
									<Pencil className="lucide" />
								</button>
								<div className="rwac-chan" title="Delivery channel">
									{PROVIDERS[n.notificationType].label}
								</div>
								<Menu
									label="Rule actions"
									triggerClassName="icon-btn"
									align="right"
									width={220}
									trigger={<EllipsisVertical className="lucide" />}
								>
									<button
										type="button"
										className="mi"
										onClick={() => void test(n)}
									>
										<Send className="lucide" />
										Send test
									</button>
									<button
										type="button"
										className="mi"
										onClick={() => setEditing(n)}
									>
										<Pencil className="lucide" />
										Edit rule
									</button>
									<div className="msep" />
									<button
										type="button"
										className="mi danger"
										onClick={() =>
											act(async () => {
												await remove.mutateAsync({
													notificationId: n.notificationId,
												});
												await utils.notification.all.invalidate();
											}, "Rule deleted")
										}
									>
										<Trash2 className="lucide" />
										Delete rule
									</button>
								</Menu>
							</div>
						);
					})}
				</div>
			</section>

			<RuleDialog
				open={creating || !!editing}
				channel={editing}
				onClose={() => {
					setCreating(false);
					setEditing(null);
				}}
			/>
		</>
	);
}

function EventGrid({
	value,
	onChange,
}: {
	value: Events;
	onChange: (v: Events) => void;
}) {
	return (
		<div className="rwac-evgrid">
			{EVENTS.map(([k, l]) => (
				<label key={k} onClick={() => onChange({ ...value, [k]: !value[k] })}>
					<span className={cx("checkbox", value[k] && "on")}>
						{value[k] && (
							<Check className="lucide" style={{ width: 12, height: 12 }} />
						)}
					</span>
					{l}
				</label>
			))}
		</div>
	);
}

const NEW_EVENTS = pickEvents({ appDeploy: true, appBuildError: true });

function RuleDialog({
	open,
	channel: current,
	onClose,
}: {
	open: boolean;
	channel: Channel | null;
	onClose: () => void;
}) {
	const channel = useHeld(current, open);
	const utils = api.useUtils();
	const channelApi = useChannelApi();
	const nameId = useId();
	const [type, setType] = useState<ChType>("discord");
	const [name, setName] = useState("");
	const [values, setValues] = useState<Values>(() => defaults("discord"));
	const [events, setEvents] = useState<Events>(NEW_EVENTS);
	const [busy, setBusy] = useState<"save" | "test" | null>(null);

	useEffect(() => {
		if (!open) return;
		if (channel) {
			setType(channel.notificationType);
			setName(channel.name);
			setValues(fromChannel(channel));
			setEvents(pickEvents(channel));
		} else {
			setType("discord");
			setName("");
			setValues(defaults("discord"));
			setEvents(NEW_EVENTS);
		}
	}, [open, channel]);

	const pick = (t: ChType) => {
		setType(t);
		setValues(defaults(t));
	};
	const issue = problem(type, values);

	const sendTest = async () => {
		setBusy("test");
		const id = toast.loading("Sending a test notification…");
		try {
			await channelApi.test(type, values);
			toast.success("Test notification sent", { id });
		} catch (e) {
			toast.error(errMsg(e), { id });
		} finally {
			setBusy(null);
		}
	};
	const save = async () => {
		setBusy("save");
		try {
			const input = {
				name: name.trim(),
				...events,
				...toPayload(type, values),
			};
			if (channel) {
				const idKey = `${type}Id` as keyof Channel;
				await channelApi.update(type, {
					...input,
					notificationId: channel.notificationId,
					[idKey]: channel[idKey],
				});
			} else await channelApi.create(type, input);
			await utils.notification.all.invalidate();
			toast.success(
				channel ? "Notification rule saved" : "Notification rule created",
			);
			onClose();
		} catch (e) {
			toast.error(errMsg(e));
		} finally {
			setBusy(null);
		}
	};

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<DialogHead
				title={channel ? "Edit Rule" : "Custom Rule"}
				onClose={onClose}
			/>
			<div className="dialog-body rwsp-scroll">
				{channel ? (
					<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>
						Delivered with {PROVIDERS[type].label}. To switch provider, create a
						new rule and delete this one.
					</p>
				) : (
					<>
						<span className="field-label">Deliver with</span>
						<div className="rwsp-types">
							{CHANNEL_TYPES.map((t) => (
								<button
									key={t}
									type="button"
									className={cx(type === t && "on")}
									aria-pressed={type === t}
									onClick={() => pick(t)}
								>
									{PROVIDERS[t].label}
								</button>
							))}
						</div>
					</>
				)}
				<div className="rwx-field">
					<label className="field-label" htmlFor={nameId}>
						Name
					</label>
					<input
						id={nameId}
						className="input sm"
						placeholder="Deploy alerts"
						value={name}
						onChange={(e) => setName(e.target.value)}
						autoComplete="off"
					/>
				</div>
				<ChannelFields type={type} values={values} onChange={setValues} />
				<span className="field-label" style={{ marginTop: 2 }}>
					Events
				</span>
				<EventGrid value={events} onChange={setEvents} />
			</div>
			<div className="dialog-foot" style={{ alignItems: "center" }}>
				<button
					type="button"
					className="btn"
					disabled={!!busy || !!issue}
					onClick={() => void sendTest()}
				>
					<Send className="lucide" />
					Send test
				</button>
				<span
					className="grow muted"
					style={{ fontSize: 13, textAlign: "right" }}
				>
					{name.trim() ? issue : null}
				</span>
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn primary"
					disabled={!name.trim() || !!issue || !!busy}
					onClick={() => void save()}
				>
					Save Rule
				</button>
			</div>
		</Dialog>
	);
}
