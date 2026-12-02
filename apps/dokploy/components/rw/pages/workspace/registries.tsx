import {
	Container,
	EllipsisVertical,
	Pencil,
	Plug,
	Plus,
	Trash2,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { ago, PRODUCT_NAME, type RouterOutputs } from "@/components/rw/lib";
import { DockerIcon } from "@/components/icons/data-tools-icons";
import { PixelHero } from "@/components/rw/pixel-hero";
import { Logo } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { LoadingRows, useAct } from "./common";
import { Advanced, ConfirmDialog, errMsg, TextField, useHeld } from "./settings-form";

type Registry = RouterOutputs["registry"]["all"][number];

// Same rule as the engine's registryUrlSchema: hostname[:port], no scheme or path.
const HOST_RE = /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?(:\d{1,5})?$/;

export function Registries() {
	const utils = api.useUtils();
	const registries = api.registry.all.useQuery(undefined, { retry: false });
	const perms = api.user.getPermissions.useQuery(undefined, { retry: false });
	const remove = api.registry.remove.useMutation();
	const testById = api.registry.testRegistryById.useMutation();
	const act = useAct();
	const [editing, setEditing] = useState<Registry | "new" | null>(null);
	const [removing, setRemoving] = useState<Registry | null>(null);
	const removed = useHeld(removing, !!removing);
	const list = registries.data ?? [];
	const canCreate = !!perms.data?.registry.create;
	const canDelete = !!perms.data?.registry.delete;

	const test = async (r: Registry) => {
		const id = toast.loading(`Logging in to ${r.registryUrl || "Docker Hub"}…`);
		try {
			await testById.mutateAsync({ registryId: r.registryId });
			toast.success(`${r.registryName}: login succeeded`, { id });
		} catch (e) {
			toast.error(`${r.registryName}: ${errMsg(e)}`, { id });
		}
	};

	return (
		<section id="registries" style={{ paddingTop: 48 }}>
			<div className="row" style={{ justifyContent: "space-between" }}>
				<h2 className="rwws-h2">
					Docker Registries <span className="rwws-cnt">{list.length}</span>
				</h2>
				{canCreate && (
					<button
						type="button"
						className="btn rwws-soft"
						onClick={() => setEditing("new")}
					>
						<Plus className="lucide" />
						Add Registry
					</button>
				)}
			</div>
			<p className="rwws-desc" style={{ marginTop: 8 }}>
				Registries {PRODUCT_NAME} pushes builds to and pulls private images
				from.
			</p>
			{registries.isLoading ? (
				<div style={{ marginTop: 24 }}>
					<LoadingRows n={1} h={64} />
				</div>
			) : list.length ? (
				<div className="list rwws-dv-list">
					{list.map((r) => (
						<div key={r.registryId} className="rwsp-row">
							<span className="rwsp-ico">
								<Container className="lucide" />
							</span>
							<div className="grow" style={{ minWidth: 0 }}>
								<div className="n">{r.registryName}</div>
								<div className="d mono">
									{[
										r.registryUrl || "docker.io",
										r.username,
										r.imagePrefix,
										`added ${ago(r.createdAt)}`,
									]
										.filter(Boolean)
										.join(" · ")}
								</div>
							</div>
							<Menu
								label={`${r.registryName} actions`}
								triggerClassName="icon-btn sm"
								align="right"
								width={220}
								trigger={<EllipsisVertical className="lucide" />}
							>
								<button
									type="button"
									className="mi"
									onClick={() => void test(r)}
								>
									<Plug className="lucide" />
									Test login
								</button>
								{canCreate && (
									<button
										type="button"
										className="mi"
										onClick={() => setEditing(r)}
									>
										<Pencil className="lucide" />
										Edit
									</button>
								)}
								{canDelete && (
									<>
										<div className="msep" />
										<button
											type="button"
											className="mi danger"
											onClick={() => setRemoving(r)}
										>
											<Trash2 className="lucide" />
											Remove
										</button>
									</>
								)}
							</Menu>
						</div>
					))}
				</div>
			) : (
				<div className="rwws-dash rwws-dv-empty">
					<Container className="lucide" />
					<h3>No registries</h3>
					<p>
						{canCreate ? (
							<button type="button" onClick={() => setEditing("new")}>
								Add a Docker registry
							</button>
						) : (
							"Add a Docker registry"
						)}{" "}
						to push builds or pull private images.
					</p>
				</div>
			)}
			{registries.isError && (
				<p className="rwws-err">{registries.error.message}</p>
			)}

			<RegistryDialog
				registry={editing === "new" ? null : editing}
				open={!!editing}
				onClose={() => setEditing(null)}
			/>
			<ConfirmDialog
				open={!!removing}
				title={`Remove ${removed?.registryName ?? "registry"}`}
				text={`${PRODUCT_NAME} logs out of ${removed?.registryUrl || "Docker Hub"} on this VM. Services that push to or pull from it need another registry.`}
				action="Remove"
				onClose={() => setRemoving(null)}
				onConfirm={() =>
					act(async () => {
						if (!removing) return;
						await remove.mutateAsync({ registryId: removing.registryId });
						await utils.registry.all.invalidate();
						setRemoving(null);
					}, "Registry removed")
				}
			/>
		</section>
	);
}

const EMPTY = {
	name: "",
	url: "",
	username: "",
	password: "",
	prefix: "",
	serverId: "",
};

function RegistryDialog({
	registry: current,
	open,
	onClose,
}: {
	registry: Registry | null;
	open: boolean;
	onClose: () => void;
}) {
	const registry = useHeld(current, open);
	const utils = api.useUtils();
	const act = useAct();
	const serverSel = useId();
	const deployServers = api.server.withSSHKey.useQuery(undefined, {
		enabled: open,
		retry: false,
	});
	const buildServers = api.server.buildServers.useQuery(undefined, {
		enabled: open,
		retry: false,
	});
	const create = api.registry.create.useMutation();
	const update = api.registry.update.useMutation();
	const testNew = api.registry.testRegistry.useMutation();
	const testById = api.registry.testRegistryById.useMutation();
	const [f, setF] = useState(EMPTY);
	const set = (k: keyof typeof EMPTY) => (v: string) =>
		setF((x) => ({ ...x, [k]: v }));
	useEffect(() => {
		if (!open) return;
		setF(
			registry
				? {
						name: registry.registryName,
						url: registry.registryUrl,
						username: registry.username,
						password: "",
						prefix: registry.imagePrefix ?? "",
						serverId: "",
					}
				: EMPTY,
		);
	}, [open, registry]);

	const url = f.url.trim();
	const urlError = url && !HOST_RE.test(url);
	const valid =
		!!f.username.trim() &&
		!urlError &&
		(!!registry || !!f.password);
	const serverId = f.serverId || undefined;
	const fields = {
		registryName: f.name.trim() || f.url.trim() || "Docker Hub",
		username: f.username.trim(),
		registryUrl: url,
		imagePrefix: f.prefix.trim() || null,
		registryType: "cloud" as const,
		serverId,
	};
	const busy =
		create.isPending ||
		update.isPending ||
		testNew.isPending ||
		testById.isPending;

	const test = async () => {
		const id = toast.loading(`Logging in to ${url || "Docker Hub"}…`);
		try {
			if (f.password)
				await testNew.mutateAsync({ ...fields, password: f.password });
			else if (registry)
				await testById.mutateAsync({
					registryId: registry.registryId,
					serverId,
				});
			toast.success("Login succeeded", { id });
		} catch (e) {
			toast.error(errMsg(e), { id });
		}
	};
	const save = () =>
		act(
			async () => {
				if (registry)
					await update.mutateAsync({
						...fields,
						registryId: registry.registryId,
						...(f.password ? { password: f.password } : {}),
					});
				else await create.mutateAsync({ ...fields, password: f.password });
				await utils.registry.all.invalidate();
				onClose();
			},
			registry ? "Registry saved" : "Registry added",
		);

	const servers = [
		...(deployServers.data ?? []).map((s) => ({ ...s, kind: "Deploy" })),
		...(buildServers.data ?? []).map((s) => ({ ...s, kind: "Build" })),
	];

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<PixelHero seed={89}>
				<span className="tile">
					<Logo size={28} />
				</span>
				<span className="wire" />
				<span className="tile">
					<DockerIcon />
				</span>
			</PixelHero>
			<DialogHead
				title={
					registry ? `Edit ${registry.registryName}` : "Add Docker registry"
				}
				onClose={onClose}
			/>
			<div className="dialog-body rwsp-scroll">
				<div className="rwsp-grid">
					<TextField label="Registry host" value={f.url} onChange={set("url")} placeholder="Docker Hub" mono wide />
					<TextField label="Username" value={f.username} onChange={set("username")} mono />
					<TextField
						label="Password or token"
						value={f.password}
						onChange={set("password")}
						type="password"
						mono
						placeholder={registry ? "Leave blank to keep the current one" : ""}
					/>
				</div>
				{urlError && <p className="rwws-err">Only the hostname, with an optional port: no https:// and no path.</p>}
				<Advanced open={!!registry}>
					<div className="rwsp-grid">
						<TextField label="Name" value={f.name} onChange={set("name")} placeholder={f.url.trim() || "Docker Hub"} />
						<TextField label="Image prefix" value={f.prefix} onChange={set("prefix")} placeholder="my-org" mono />
						<div className="rwx-field wide">
							<label className="field-label" htmlFor={serverSel}>
								Log in from
							</label>
							<select id={serverSel} className="input sm" value={f.serverId} onChange={(e) => set("serverId")(e.target.value)}>
								<option value="">This VM</option>
								{servers.map((s) => (
									<option key={s.serverId} value={s.serverId}>
										{s.name} · {s.kind}
									</option>
								))}
							</select>
						</div>
					</div>
				</Advanced>
			</div>
			<div className="dialog-foot">
				<button
					type="button"
					className="btn ghost"
					disabled={busy || !f.username.trim() || !!urlError || (!registry && !f.password)}
					onClick={() => void test()}
				>
					<Plug className="lucide" />
					Test login
				</button>
				<span className="grow" />
				<div className="eq-btns">
					<button type="button" className="btn" onClick={onClose}>
						Cancel
					</button>
					<button type="button" className="btn primary" disabled={!valid || busy} onClick={() => void save()}>
						{registry ? "Save" : "Add Registry"}
					</button>
				</div>
			</div>
		</Dialog>
	);
}
