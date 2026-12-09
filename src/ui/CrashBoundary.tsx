import { Component, type ErrorInfo, type ReactNode } from "react";
import {
    currentRecoverySnapshot,
    writeEmergencyBackup,
    type RecoverySnapshot,
} from "../app/crashRecovery";
import { tauriFs } from "../platform/tauriFs";
import "./CrashBoundary.css";

type BackupState =
    | { kind: "saving" }
    | { kind: "saved"; fileName: string }
    | { kind: "nothing" }
    | { kind: "failed" };

interface Props {
    children: ReactNode;
}

interface State {
    error: Error | null;
    componentStack: string;
    backup: BackupState;
}

function describe(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

// Top-level error boundary: a render error would otherwise unmount the whole
// app (blank window) and lose the open chart. Shows what happened and writes
// the unsaved chart into the map's backups (listed in Version History).
export class CrashBoundary extends Component<Props, State> {
    state: State = {
        error: null,
        componentStack: "",
        backup: { kind: "saving" },
    };

    // Taken during render, before the crashed tree unmounts
    private snapshot: RecoverySnapshot | null = null;

    static getDerivedStateFromError(error: unknown): Partial<State> {
        return { error: describe(error), backup: { kind: "saving" } };
    }

    componentDidCatch(error: unknown, info: ErrorInfo): void {
        console.error("[hiro] UI crashed", error, info.componentStack);
        this.setState({ componentStack: info.componentStack ?? "" });
        this.snapshot = currentRecoverySnapshot();
        void this.saveBackup();
    }

    private saveBackup = async (): Promise<void> => {
        const snapshot = this.snapshot;
        if (!snapshot || snapshot.readOnly || !snapshot.dirty) {
            this.setState({ backup: { kind: "nothing" } });
            return;
        }
        this.setState({ backup: { kind: "saving" } });
        const fileName = await writeEmergencyBackup(tauriFs, snapshot);
        this.setState({
            backup: fileName ? { kind: "saved", fileName } : { kind: "failed" },
        });
    };

    private copyDetails = (): void => {
        const { error, componentStack } = this.state;
        const text = `${error?.stack ?? error?.message ?? ""}\n${componentStack}`;
        void navigator.clipboard?.writeText(text).catch(() => {});
    };

    render(): ReactNode {
        const { error, backup } = this.state;
        if (!error) return this.props.children;

        return (
            <div className="crash-screen" role="alert">
                <div className="crash-card">
                    <h1>Hiro ran into a problem</h1>
                    <p className="crash-lead">
                        Part of the interface stopped working. Reload Hiro to
                        continue.
                    </p>
                    <p className={`crash-backup crash-backup-${backup.kind}`}>
                        {backup.kind === "saving" &&
                            "Saving your unsaved changes…"}
                        {backup.kind === "saved" && (
                            <>
                                Your unsaved changes were saved as a backup (
                                <code>{backup.fileName}</code>). Open the map
                                again and restore it from Version History.
                            </>
                        )}
                        {backup.kind === "nothing" &&
                            "There were no unsaved changes to recover."}
                        {backup.kind === "failed" &&
                            "Your unsaved changes could not be saved automatically."}
                    </p>
                    <pre className="crash-error">{error.message}</pre>
                    <div className="crash-actions">
                        {(backup.kind === "failed" ||
                            backup.kind === "saved") && (
                            <button type="button" onClick={this.saveBackup}>
                                Save backup again
                            </button>
                        )}
                        <button type="button" onClick={this.copyDetails}>
                            Copy error details
                        </button>
                        <button
                            type="button"
                            className="crash-primary"
                            onClick={() => window.location.reload()}
                        >
                            Reload Hiro
                        </button>
                    </div>
                </div>
            </div>
        );
    }
}
