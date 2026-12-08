import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initMapDataStorage } from "./app/storage";

// Per-map data is read before the first render so every store starts from
// what is on disk (loading never throws; errors are shown once App listens)
void initMapDataStorage().finally(() => {
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
        <React.StrictMode>
            <App />
        </React.StrictMode>,
    );
});
