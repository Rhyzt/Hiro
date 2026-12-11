import type { ShowcasePluginRun } from "../app/useShowcasePlugins";
import {
    areParamsAtDefaults,
    defaultParamValues,
    isParamVisible,
} from "../core/plugins/runner";
import type { PluginCatalogEntry } from "../core/plugins/types";
import type { ShowcasePluginParams } from "../core/showcase";
import { PluginParamField } from "./PluginParamField";

interface ShowcasePluginSettingsProps {
    name: string;
    // Missing when the plugin was removed or disabled
    entry: PluginCatalogEntry | undefined;
    // Only the settings the user changed
    params: ShowcasePluginParams;
    run: ShowcasePluginRun | undefined;
    keyCount: number;
    onChange: (params: ShowcasePluginParams) => void;
}

// Settings of one plugin element of the showcase, and why it shows nothing
export function ShowcasePluginSettings({
    name,
    entry,
    params,
    run,
    keyCount,
    onChange,
}: ShowcasePluginSettingsProps) {
    const defs = entry?.meta.params ?? [];
    const values = { ...defaultParamValues(defs, keyCount), ...params };
    return (
        <>
            <strong>{name}</strong>
            {defs
                .filter((def) => isParamVisible(def, values))
                .map((def) => (
                    <PluginParamField
                        key={def.key}
                        def={def}
                        value={values[def.key]}
                        keyCount={keyCount}
                        onChange={(v) =>
                            onChange({
                                ...params,
                                [def.key]: v as boolean | number | string,
                            })
                        }
                    />
                ))}
            {run?.error && (
                <div className="panel-hint danger-hint">{run.error}</div>
            )}
            {run && !run.error && !run.loading && run.frames.length === 0 && (
                <div className="panel-hint">Nothing to show for this map.</div>
            )}
            {defs.length > 0 && (
                <button
                    type="button"
                    className="btn-compact"
                    disabled={areParamsAtDefaults(defs, values, keyCount)}
                    onClick={() => onChange({})}
                >
                    Reset to defaults
                </button>
            )}
        </>
    );
}
