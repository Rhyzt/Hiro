import { useEffect, useMemo, useState } from "react";
import {
    buildFeedbackIssueUrl,
    describeUserAgent,
    formatFeedbackSystemInfo,
    type FeedbackKind,
} from "../core/feedback";
import { loadAppVersion, openExternalUrl } from "../platform/appWindow";
import { Modal } from "./Modal";

interface FeedbackModalProps {
    // What Hiro shows now ("Home", "Library Explorer", "Editor"...)
    screen: string;
    // The open map's format and keymode (editor only; never its name)
    chartFormat: string | null;
    keyCount: number | null;
    initialKind?: FeedbackKind;
    onClose: () => void;
}

interface FieldDef {
    id: string;
    label: string;
    placeholder: string;
    rows: number;
}

const FIELDS: Record<FeedbackKind, readonly FieldDef[]> = {
    bug: [
        {
            id: "what-happened",
            label: "What happened?",
            placeholder: "Describe the problem",
            rows: 4,
        },
        {
            id: "steps",
            label: "Steps to reproduce",
            placeholder: "1. Open a 7K .osu map\n2. ...",
            rows: 3,
        },
        {
            id: "expected",
            label: "What did you expect?",
            placeholder: "",
            rows: 2,
        },
    ],
    feature: [
        {
            id: "problem",
            label: "What would it help with?",
            placeholder: "The problem or the workflow it would make easier",
            rows: 3,
        },
        {
            id: "proposal",
            label: "Your idea",
            placeholder: "How you imagine it working",
            rows: 4,
        },
    ],
};

// Settings → Report a bug / Suggest a feature: a short form that opens a
// prefilled GitHub issue in the browser (reviewed and sent from there)
export function FeedbackModal({
    screen,
    chartFormat,
    keyCount,
    initialKind = "bug",
    onClose,
}: FeedbackModalProps) {
    const [kind, setKind] = useState<FeedbackKind>(initialKind);
    const [title, setTitle] = useState("");
    const [values, setValues] = useState<Record<string, string>>({});
    const [includeSystem, setIncludeSystem] = useState(true);
    const [appVersion, setAppVersion] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let alive = true;
        void loadAppVersion().then((v) => {
            if (alive) setAppVersion(v);
        });
        return () => {
            alive = false;
        };
    }, []);

    const systemInfo = useMemo(() => {
        const ua = describeUserAgent(navigator.userAgent);
        return formatFeedbackSystemInfo({
            appVersion,
            os: ua.os,
            webView: ua.webView,
            screen,
            chartFormat,
            keyCount,
        });
    }, [appVersion, screen, chartFormat, keyCount]);

    const fields = FIELDS[kind];
    const mainField = fields[0].id;
    const canSend =
        title.trim() !== "" && (values[mainField] ?? "").trim() !== "";

    async function send() {
        if (!canSend) return;
        const draftFields: Record<string, string> = {};
        for (const f of fields) draftFields[f.id] = values[f.id] ?? "";
        const url = buildFeedbackIssueUrl({
            kind,
            title,
            fields: draftFields,
            systemInfo: includeSystem ? systemInfo : null,
        });
        try {
            await openExternalUrl(url);
            onClose();
        } catch (e) {
            setError(
                `Could not open the browser (${e instanceof Error ? e.message : String(e)}).`,
            );
        }
    }

    return (
        <Modal
            ariaLabel="Report a bug or suggest a feature"
            className="modal-card feedback-modal"
            as="form"
            // A stray click outside must not lose what was typed
            closeOnBackdrop={false}
            onClose={onClose}
            onSubmit={(e) => {
                e.preventDefault();
                void send();
            }}
        >
            <h3 className="batch-modal-title">Feedback</h3>
            <div className="sub-tabs">
                <button
                    type="button"
                    className={`sub-tab accent${kind === "bug" ? " active" : ""}`}
                    onClick={() => setKind("bug")}
                >
                    Report a bug
                </button>
                <button
                    type="button"
                    className={`sub-tab accent${kind === "feature" ? " active" : ""}`}
                    onClick={() => setKind("feature")}
                >
                    Suggest a feature
                </button>
            </div>

            <label className="field-row">
                <span className="field-label">Title</span>
                <input
                    type="text"
                    value={title}
                    maxLength={120}
                    data-autofocus
                    placeholder={
                        kind === "bug"
                            ? "Short summary of the problem"
                            : "Short summary of the idea"
                    }
                    onChange={(e) => setTitle(e.target.value)}
                />
            </label>

            {fields.map((f) => (
                <label key={`${kind}-${f.id}`} className="field-row">
                    <span className="field-label">{f.label}</span>
                    <textarea
                        rows={f.rows}
                        value={values[f.id] ?? ""}
                        placeholder={f.placeholder}
                        onChange={(e) =>
                            setValues((prev) => ({
                                ...prev,
                                [f.id]: e.target.value,
                            }))
                        }
                    />
                </label>
            ))}

            <label
                className="check-row"
                title="Hiro version, OS, current screen and the open map's format and keymode. No file or map names."
            >
                <input
                    type="checkbox"
                    checked={includeSystem}
                    onChange={(e) => setIncludeSystem(e.target.checked)}
                />
                <span>Include system info</span>
            </label>
            {includeSystem && (
                <pre className="feedback-system-info">{systemInfo}</pre>
            )}

            <p className="collab-offer-note">
                Opens a prefilled issue on GitHub in your browser. You need a
                GitHub account; there you can review it, add screenshots and
                submit it.
            </p>
            {error !== null && <div className="collab-join-error">{error}</div>}

            <div className="modal-actions">
                <button type="button" onClick={onClose}>
                    Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={!canSend}>
                    Continue on GitHub
                </button>
            </div>
        </Modal>
    );
}
