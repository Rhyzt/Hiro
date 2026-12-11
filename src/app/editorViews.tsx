import { memo, useState, type ComponentType, type JSX } from "react";
import { createPropsStabilizer } from "../core/stableProps";
import { Inspector, type InspectorProps } from "../ui/Inspector";
import { PluginsPanel } from "../ui/PluginsPanel";
import { ToolRail } from "../ui/ToolRail";
import { TopBar } from "../ui/TopBar";
import { TransportBar } from "../ui/TransportBar";

// Same object while only callbacks change; callbacks become stable wrappers
// that call the latest version (see core/stableProps.ts)
export function useStableProps<T extends object>(props: T): T {
    const [stabilize] = useState(() => createPropsStabilizer<T>());
    return stabilize(props);
}

// Memoized component that receives App's inline callbacks without
// re-rendering when nothing else changed
function stableMemo<P extends object>(
    Component: ComponentType<P>,
    displayName: string,
): (props: P) => JSX.Element {
    const Memo = memo(Component) as unknown as ComponentType<P>;
    function Stable(props: P) {
        const stable = useStableProps(props);
        return <Memo {...stable} />;
    }
    Stable.displayName = displayName;
    return Stable;
}

export const StableTopBar = stableMemo(TopBar, "StableTopBar");
export const StableToolRail = stableMemo(ToolRail, "StableToolRail");
export const StableTransportBar = stableMemo(
    TransportBar,
    "StableTransportBar",
);
export const StablePluginsPanel = stableMemo(
    PluginsPanel,
    "StablePluginsPanel",
);

const MemoInspector = memo(Inspector);

// Inspector props are grouped objects: each group is stabilized on its own
export function StableInspector(props: InspectorProps) {
    const editor = useStableProps(props.editor);
    const view = useStableProps(props.view);
    const audio = useStableProps(props.audio);
    const timing = useStableProps(props.timing);
    const map = useStableProps(props.map);
    const patterns = useStableProps(props.patterns);
    const windows = useStableProps(props.windows);
    const docked = useStableProps(props.docked);
    return (
        <MemoInspector
            editor={editor}
            view={view}
            audio={audio}
            timing={timing}
            map={map}
            patterns={patterns}
            windows={windows}
            docked={docked}
            // App memoizes both (see collabPanel / historyPanel in App.tsx)
            collab={props.collab}
            history={props.history}
        />
    );
}
