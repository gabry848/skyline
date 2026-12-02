import { LogExplorer } from "../sections/logs";
import type { TabProps } from ".";

export function LogsTab({ service: s }: TabProps) {
	return <LogExplorer key={s.id} scope={{ id: s.id, name: s.name }} />;
}
