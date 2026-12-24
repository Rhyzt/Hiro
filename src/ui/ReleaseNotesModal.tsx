import { Fragment, useMemo } from "react";
import {
    countNewerVersions,
    parseReleaseNotes,
    splitNotesByVersion,
    type NotesBlock,
    type NotesInline,
} from "../core/releaseNotes";
import { Modal } from "./Modal";

interface ReleaseNotesModalProps {
    // e.g. "What's new in Hiro v1.1"
    title: string;
    // Markdown (see core/releaseNotes.ts)
    notes: string;
    // The last version whose notes were seen: older ones start folded
    seenVersion: string | null;
    onClose: () => void;
    // An update's notes: install it from here too
    onInstall?: () => void;
}

function Inlines({ inlines }: { inlines: readonly NotesInline[] }) {
    return (
        <>
            {inlines.map((inline, i) => {
                switch (inline.kind) {
                    case "bold":
                        return <strong key={i}>{inline.text}</strong>;
                    case "code":
                        return <code key={i}>{inline.text}</code>;
                    default:
                        return <Fragment key={i}>{inline.text}</Fragment>;
                }
            })}
        </>
    );
}

function Block({ block }: { block: NotesBlock }) {
    switch (block.kind) {
        case "heading":
            return block.level <= 1 ? (
                <h3 className="release-notes-heading">
                    <Inlines inlines={block.inlines} />
                </h3>
            ) : (
                <h4 className="release-notes-heading">
                    <Inlines inlines={block.inlines} />
                </h4>
            );
        case "paragraph":
            return (
                <p className="release-notes-paragraph">
                    <Inlines inlines={block.inlines} />
                </p>
            );
        case "list":
            return (
                <ul className="release-notes-list">
                    {block.items.map((item, i) => (
                        <li key={i}>
                            <Inlines inlines={item} />
                        </li>
                    ))}
                </ul>
            );
    }
}

function Blocks({ markdown }: { markdown: string }) {
    const blocks = useMemo(() => parseReleaseNotes(markdown), [markdown]);
    return (
        <>
            {blocks.map((block, i) => (
                <Block key={i} block={block} />
            ))}
        </>
    );
}

// What's new: the release notes of the installed version (opened by itself
// on its first start) or of an available update (the update notice's
// What's new button), in a window like Options. The notes of the versions
// before it are in folding boxes, open for the ones not seen yet.
export function ReleaseNotesModal({
    title,
    notes,
    seenVersion,
    onClose,
    onInstall,
}: ReleaseNotesModalProps) {
    const { intro, versions } = useMemo(() => splitNotesByVersion(notes), [notes]);
    const newer = countNewerVersions(versions, seenVersion);

    return (
        <Modal
            className="modal-card options-modal release-notes-modal"
            ariaLabel={title}
            onClose={onClose}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">{title}</h3>
            </div>
            <div className="options-body release-notes-body">
                <Blocks markdown={intro} />
                {versions.length > 0 && <Blocks markdown={versions[0].body} />}
                {versions.length > 1 && (
                    <>
                        <h3 className="release-notes-heading">Previous versions</h3>
                        {versions.slice(1).map((v, i) => (
                            <details
                                key={v.version}
                                className="release-notes-version"
                                open={i + 1 < newer}
                            >
                                <summary>Hiro v{v.version}</summary>
                                <div className="release-notes-version-body">
                                    <Blocks markdown={v.body} />
                                </div>
                            </details>
                        ))}
                    </>
                )}
            </div>
            <div className="modal-actions">
                <button
                    className={onInstall ? undefined : "btn-primary"}
                    data-autofocus={onInstall ? undefined : true}
                    onClick={onClose}
                >
                    Close
                </button>
                {onInstall && (
                    <button
                        className="btn-primary"
                        data-autofocus
                        onClick={() => {
                            onClose();
                            onInstall();
                        }}
                    >
                        Install &amp; restart
                    </button>
                )}
            </div>
        </Modal>
    );
}
