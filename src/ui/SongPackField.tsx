import { useEffect, useRef, useState } from "react";
import { initialPack, type SongPacks } from "../core/copyToLibrary";
import type { LibrarySource } from "../core/library";
import { listSongPacks } from "../platform/tauriFs";

const NEW_PACK = "new";

// Last pack picked in each library (by its folder) since Hiro started
const lastPacks = new Map<string, string>();

interface SongPackFieldProps {
    library: LibrarySource;
    // Pack folder, "" for the songs folder itself, null while none is chosen
    pack: string | null;
    disabled?: boolean;
    onChange: (pack: string | null) => void;
}

// StepMania and Etterna keep songs in packs: Songs/<Pack>/<Song>
export function SongPackField({
    library,
    pack,
    disabled,
    onChange,
}: SongPackFieldProps) {
    const [listed, setListed] = useState<SongPacks | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [naming, setNaming] = useState(false);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    const { rootPath } = library;
    useEffect(() => {
        let cancelled = false;
        setListed(null);
        setError(null);
        setNaming(false);
        onChangeRef.current(null);
        listSongPacks(rootPath).then(
            (found) => {
                if (cancelled) return;
                const first = initialPack(found, lastPacks.get(rootPath));
                setListed(found);
                setNaming(first === null);
                onChangeRef.current(first);
            },
            (e: unknown) => {
                if (cancelled) return;
                setError(e instanceof Error ? e.message : String(e));
            },
        );
        return () => {
            cancelled = true;
        };
    }, [rootPath]);

    function choose(next: string | null) {
        if (next !== null) lastPacks.set(rootPath, next);
        onChange(next);
    }

    return (
        <div className="field-row span-2">
            <label className="field-row">
                <span className="field-label">Pack</span>
                <select
                    value={naming || pack === null ? NEW_PACK : `=${pack}`}
                    disabled={disabled || listed === null}
                    onChange={(e) => {
                        const isNew = e.target.value === NEW_PACK;
                        setNaming(isNew);
                        choose(isNew ? null : e.target.value.slice(1));
                    }}
                >
                    {listed?.packs.map((name) => (
                        <option key={name} value={`=${name}`}>
                            {name}
                        </option>
                    ))}
                    {listed?.hasLooseSongs && (
                        <option value="=">No pack (songs folder)</option>
                    )}
                    <option value={NEW_PACK}>
                        {listed === null && error === null
                            ? "Loading packs…"
                            : "New pack…"}
                    </option>
                </select>
            </label>
            {naming && (
                <input
                    type="text"
                    aria-label="New pack name"
                    placeholder="New pack name"
                    disabled={disabled}
                    value={pack ?? ""}
                    onChange={(e) =>
                        choose(
                            e.target.value.trim() === ""
                                ? null
                                : e.target.value,
                        )
                    }
                />
            )}
            {error !== null && (
                <span className="panel-hint danger-hint">{error}</span>
            )}
        </div>
    );
}
