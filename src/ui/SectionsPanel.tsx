import { useEffect, useState } from "react";
import { usePlaybackSelector } from "../app/playbackTime";
import type { CollabMember, CollabSelf } from "../app/useCollabSession";
import { isAssigned, isAssignedTo } from "../core/collab/sectionAccess";
import type { Note } from "../core/model";
import {
    countNotesInSection,
    MAX_SECTION_ASSIGNEES,
    noteIdsInSection,
    SECTION_COLORS,
    type ChartSection,
    type SectionAssignee,
    type SectionPatch,
} from "../core/sections";
import { TimeRangeEditor } from "./TimeRangeEditor";

// Collab session info the panel needs to assign sections to mappers
export interface SectionsCollab {
    members: readonly CollabMember[];
    self: CollabSelf;
}

interface SectionsPanelProps {
    sections: readonly ChartSection[];
    notes: readonly Note[];
    selectedCount: number;
    maxTime: number;
    // Only during a collab session
    collab?: SectionsCollab;
    onSeek: (ms: number) => void;
    onSelectNotes: (ids: number[]) => void;
    onAdd: () => void;
    onUpdate: (id: string, patch: SectionPatch) => void;
    onToggleLock: (id: string) => void;
    onSetAllLocked: (locked: boolean) => void;
    onRemove: (id: string) => void;
}

function assigneeNames(section: ChartSection): string {
    return (section.assignees ?? []).map((a) => a.name).join(", ");
}

// What a guest is told about who may edit a section
function guestAssignmentHint(section: ChartSection, selfUid: string): string {
    if (!isAssigned(section)) {
        return "Not assigned to anyone: every mapper can edit it.";
    }
    if (!isAssignedTo(section, selfUid)) {
        return `Assigned to ${assigneeNames(section)}: only they and the host can edit the notes inside.`;
    }
    const others = (section.assignees ?? []).filter((a) => a.uid !== selfUid);
    const shared =
        others.length > 0 ? ` (with ${others.map((a) => a.name).join(", ")})` : "";
    return `Assigned to you${shared}. Only the host can change this section.`;
}

interface AssignSectionProps {
    section: ChartSection;
    collab: SectionsCollab;
    onUpdate: (id: string, patch: SectionPatch) => void;
}

// Host: pick the mappers who may edit the notes of a section
function AssignSection({ section, collab, onUpdate }: AssignSectionProps) {
    const assigned = section.assignees ?? [];
    // Online guests, plus anyone assigned who is offline now
    const options: SectionAssignee[] = collab.members
        .filter((m) => !m.isHost)
        .map((m) => ({ uid: m.uid, name: m.label }));
    for (const a of assigned) {
        if (!options.some((o) => o.uid === a.uid)) options.push(a);
    }

    function toggle(option: SectionAssignee, on: boolean) {
        const next = on
            ? [...assigned, option].slice(0, MAX_SECTION_ASSIGNEES)
            : assigned.filter((a) => a.uid !== option.uid);
        onUpdate(section.id, { assignees: next });
    }

    return (
        <div className="section-assign">
            <span className="field-label">Assign to</span>
            {options.length === 0 ? (
                <span className="panel-hint">
                    No other mappers are in the session yet.
                </span>
            ) : (
                options.map((option) => {
                    const online = collab.members.some(
                        (m) => m.uid === option.uid,
                    );
                    return (
                        <label key={option.uid} className="check-row">
                            <input
                                type="checkbox"
                                checked={assigned.some((a) => a.uid === option.uid)}
                                onChange={(e) => toggle(option, e.target.checked)}
                            />
                            <span>
                                {option.name}
                                {!online && (
                                    <span className="muted"> (offline)</span>
                                )}
                            </span>
                        </label>
                    );
                })
            )}
            <span className="panel-hint">
                Only the assigned mappers and you can edit the notes inside.
            </span>
        </div>
    );
}

function formatShortTime(ms: number): string {
    const safe = Math.max(0, Math.round(ms));
    const minutes = Math.floor(safe / 60000);
    const seconds = Math.floor((safe % 60000) / 1000);
    const millis = safe % 1000;
    return (
        String(minutes).padStart(2, "0") +
        ":" +
        String(seconds).padStart(2, "0") +
        "." +
        String(millis).padStart(3, "0")
    );
}

export function SectionsPanel({
    sections,
    notes,
    selectedCount,
    maxTime,
    collab,
    onSeek,
    onSelectNotes,
    onAdd,
    onUpdate,
    onToggleLock,
    onSetAllLocked,
    onRemove,
}: SectionsPanelProps) {
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [nameDraft, setNameDraft] = useState("");

    const selected =
        sections.find((s) => s.id === selectedId) ?? sections[0] ?? null;

    useEffect(() => {
        if (selected && selected.id !== selectedId) {
            setSelectedId(selected.id);
        } else if (!selected && selectedId !== null) {
            setSelectedId(null);
        }
    }, [selected, selectedId]);

    useEffect(() => {
        setNameDraft(selected?.name ?? "");
    }, [selected?.id, selected?.name]);

    const lockedCount = sections.filter((s) => s.locked).length;
    const allLocked = sections.length > 0 && lockedCount === sections.length;
    const limitMs = Math.max(3600000, Math.round(maxTime));
    // Ids of the sections under the playhead, joined into a string so this
    // only re-renders when playback enters or leaves a section
    const activeKey = usePlaybackSelector((t) =>
        sections
            .filter((s) => t >= s.start && t <= s.end)
            .map((s) => s.id)
            .join("\u0000"),
    );
    const activeIds = new Set(activeKey ? activeKey.split("\u0000") : []);

    // Collab guests cannot change a section the host assigned
    const isGuest = collab !== undefined && !collab.self.isHost;
    const hostOnly = (sec: ChartSection) => isGuest && isAssigned(sec);
    const selectedHostOnly = selected !== null && hostOnly(selected);
    const selectNotesButton = selected !== null && (
        <button
            className="btn-compact"
            title="Select all notes overlapping this section (useful for copying)"
            onClick={() => onSelectNotes(noteIdsInSection(notes, selected))}
        >
            Select
        </button>
    );

    function commitName() {
        if (!selected) return;
        const trimmed = nameDraft.trim();
        if (trimmed && trimmed !== selected.name) {
            onUpdate(selected.id, { name: trimmed });
        } else {
            setNameDraft(selected.name);
        }
    }

    return (
        <>
            <section className="panel-section">
                <div className="section-header-row">
                    <h3 className="section-title">
                        Sections ({sections.length})
                    </h3>
                    <div className="seg-inline">
                        {sections.length > 0 && (
                            <button
                                className="btn-compact"
                                title={
                                    allLocked
                                        ? "Unlock all sections"
                                        : "Lock all sections"
                                }
                                onClick={() => onSetAllLocked(!allLocked)}
                            >
                                {allLocked ? "Unlock all" : "Lock all"}
                            </button>
                        )}
                        <button
                            className="btn-compact"
                            title={
                                selectedCount > 0
                                    ? "Create a section covering the current note selection"
                                    : "Create a section starting at the current cursor"
                            }
                            onClick={onAdd}
                        >
                            {selectedCount > 0 ? "+ From sel" : "+ At cursor"}
                        </button>
                    </div>
                </div>

                {sections.length === 0 ? (
                    <div className="panel-hint">
                        No sections yet. Select notes or place the cursor and
                        click &quot;
                        {selectedCount > 0 ? "+ From sel" : "+ At cursor"}&quot;
                        to mark and lock a range.
                    </div>
                ) : (
                    <div className="timing-list">
                        {sections.map((sec) => {
                            const isSelected = sec.id === selected?.id;
                            const isActive = activeIds.has(sec.id);
                            const noteCount = countNotesInSection(notes, sec);
                            return (
                                <div
                                    key={sec.id}
                                    className={`section-row${
                                        isSelected ? " selected" : ""
                                    }${isActive ? " active" : ""}${
                                        sec.locked ? " locked" : ""
                                    }`}
                                >
                                    <button
                                        className="section-row-main"
                                        onClick={() => {
                                            setSelectedId(sec.id);
                                            onSeek(sec.start);
                                        }}
                                    >
                                        <span
                                            className="section-color-dot"
                                            style={{ background: sec.color }}
                                        />
                                        <span className="section-row-info">
                                            <span className="section-row-name">
                                                {sec.name}
                                            </span>
                                            <span className="timing-time">
                                                {formatShortTime(sec.start)} ·{" "}
                                                {noteCount}n
                                                {isAssigned(sec) &&
                                                    ` · @${assigneeNames(sec)}`}
                                            </span>
                                        </span>
                                    </button>
                                    <button
                                        className={`section-lock-btn${
                                            sec.locked ? " locked" : ""
                                        }`}
                                        disabled={hostOnly(sec)}
                                        title={
                                            hostOnly(sec)
                                                ? "Assigned by the host: only the host can change it"
                                                : sec.locked
                                                  ? "Unlock section"
                                                  : "Lock section to protect notes inside"
                                        }
                                        onClick={() => onToggleLock(sec.id)}
                                    >
                                        {sec.locked ? "Locked" : "Open"}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {selected && (
                <section className="panel-section">
                    <div className="section-header-row">
                        <h3 className="section-title">Selected Section</h3>
                        <button
                            className="btn-compact danger-text"
                            title="Delete section (notes inside are kept)"
                            disabled={selectedHostOnly}
                            onClick={() => onRemove(selected.id)}
                        >
                            Delete
                        </button>
                    </div>

                    {collab !== undefined && collab.self.isHost && (
                        <AssignSection
                            section={selected}
                            collab={collab}
                            onUpdate={onUpdate}
                        />
                    )}
                    {collab !== undefined && !collab.self.isHost && (
                        <div className="panel-hint">
                            {guestAssignmentHint(selected, collab.self.uid)}
                        </div>
                    )}

                    <fieldset
                        className="section-edit-fields"
                        disabled={selectedHostOnly}
                    >
                        <label className="field-row">
                            <span className="field-label">Name</span>
                            <input
                                type="text"
                                value={nameDraft}
                                placeholder="Section name (e.g. Chorus 1)"
                                onChange={(e) => setNameDraft(e.target.value)}
                                onBlur={commitName}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        commitName();
                                        e.currentTarget.blur();
                                    } else if (e.key === "Escape") {
                                        setNameDraft(selected.name);
                                        e.currentTarget.blur();
                                    }
                                }}
                            />
                        </label>

                        <label className="check-row">
                            <input
                                type="checkbox"
                                checked={selected.locked}
                                onChange={(e) =>
                                    onUpdate(selected.id, {
                                        locked: e.target.checked,
                                    })
                                }
                            />
                            <span>Lock notes inside this section</span>
                        </label>

                        <div className="inline-row">
                            <span>Color</span>
                            <div className="color-swatches">
                                {SECTION_COLORS.map((c) => (
                                    <button
                                        key={c}
                                        className={`color-swatch${
                                            selected.color === c ? " active" : ""
                                        }`}
                                        style={{ background: c }}
                                        title={`Set section color ${c}`}
                                        onClick={() =>
                                            onUpdate(selected.id, { color: c })
                                        }
                                    />
                                ))}
                            </div>
                        </div>

                        <TimeRangeEditor
                            start={selected.start}
                            end={selected.end}
                            maxMs={limitMs}
                            onChange={(patch) => onUpdate(selected.id, patch)}
                            onSeek={onSeek}
                        >
                            {!selectedHostOnly && selectNotesButton}
                        </TimeRangeEditor>
                    </fieldset>
                    {/* Still usable when only the host may change the section */}
                    {selectedHostOnly && (
                        <div className="inline-row">{selectNotesButton}</div>
                    )}
                </section>
            )}
        </>
    );
}
