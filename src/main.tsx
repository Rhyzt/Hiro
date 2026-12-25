import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initMapDataStorage } from "./app/storage";
import { installGlobalErrorLogging } from "./app/crashRecovery";
import { installDifficultyBackends } from "./platform/difficultyBackends";
import { ConfirmHost } from "./ui/ConfirmModal";
import { CrashBoundary } from "./ui/CrashBoundary";
import { ToastHost } from "./ui/ToastHost";

installGlobalErrorLogging();
installDifficultyBackends();

// Per-map data is read before the first render so every store starts from
// what is on disk (loading never throws; errors are shown once App listens)
void initMapDataStorage().finally(() => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement, {
        // Errors no boundary caught (the boundary itself failing)
        onUncaughtError: (error, info) => {
            console.error("[hiro] uncaught render error", error, info);
        },
    }).render(
        <React.StrictMode>
            <CrashBoundary>
                <App />
                <ToastHost />
                <ConfirmHost />
            </CrashBoundary>
        </React.StrictMode>,
    );
});
