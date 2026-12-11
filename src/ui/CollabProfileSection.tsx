import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
    AVATAR_SIDE_PX,
    cleanProfileName,
    MAX_AVATAR_BYTES,
    MAX_PROFILE_NAME_CHARS,
} from "../core/collab/protocol";
import { peerColor, shortUid } from "../core/collab/roster";
import type { Settings } from "../core/settings";
import {
    getCollabIdentity,
    type CollabIdentity,
} from "../platform/collabTransport";
import { createAvatarImage } from "../platform/media";
import { CollabColorPicker, CursorLabelToggle } from "./CollabColorPicker";
import { CollabAvatar } from "./CollabPeersChip";

interface CollabProfileSectionProps {
    settings: Settings;
    onChange: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

// Options → General: what other mappers see of you in collab sessions
export function CollabProfileSection({
    settings,
    onChange,
}: CollabProfileSectionProps) {
    const [nameDraft, setNameDraft] = useState(settings.collabProfileName);
    const [identity, setIdentity] = useState<CollabIdentity | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        setNameDraft(settings.collabProfileName);
    }, [settings.collabProfileName]);

    useEffect(() => {
        let alive = true;
        getCollabIdentity()
            .then((id) => {
                if (alive) setIdentity(id);
            })
            .catch((e: unknown) => console.warn("[collab] no identity", e));
        return () => {
            alive = false;
        };
    }, []);

    function commitName() {
        const cleaned = cleanProfileName(nameDraft);
        setNameDraft(cleaned);
        if (cleaned !== settings.collabProfileName) {
            onChange("collabProfileName", cleaned);
        }
    }

    async function pickAvatar() {
        setError(null);
        const picked = await open({
            title: "Select Profile Picture",
            filters: [
                {
                    name: "Images",
                    extensions: ["jpg", "jpeg", "png", "webp", "bmp"],
                },
            ],
        });
        if (!picked || Array.isArray(picked)) return;
        try {
            const avatar = await createAvatarImage(
                picked,
                AVATAR_SIDE_PX,
                MAX_AVATAR_BYTES,
            );
            onChange("collabProfileAvatar", avatar);
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
    }

    const previewName = cleanProfileName(nameDraft) || "Mapper";
    const uid = identity?.uid ?? "";
    const autoColor = peerColor(uid);

    return (
        <section className="options-section">
            <h4 className="section-title">Collab Profile</h4>
            <div className="collab-profile-row">
                <CollabAvatar
                    member={{
                        name: previewName,
                        avatar: settings.collabProfileAvatar || undefined,
                        color: settings.collabProfileColor || autoColor,
                    }}
                    size={48}
                />
                <div className="collab-profile-fields">
                    <label className="field-row">
                        <span className="field-label">Name</span>
                        <input
                            type="text"
                            value={nameDraft}
                            maxLength={MAX_PROFILE_NAME_CHARS * 2}
                            placeholder="The name other mappers see"
                            onChange={(e) => setNameDraft(e.target.value)}
                            onBlur={commitName}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") e.currentTarget.blur();
                            }}
                        />
                    </label>
                    <div className="inline-row">
                        <button
                            className="btn-compact"
                            onClick={() => void pickAvatar()}
                        >
                            {settings.collabProfileAvatar
                                ? "Change picture…"
                                : "Add picture…"}
                        </button>
                        {settings.collabProfileAvatar && (
                            <button
                                className="btn-compact"
                                onClick={() => onChange("collabProfileAvatar", "")}
                            >
                                Remove
                            </button>
                        )}
                    </div>
                </div>
            </div>
            <div className="field-row">
                <span className="field-label">Color</span>
                <CollabColorPicker
                    value={settings.collabProfileColor}
                    autoColor={autoColor}
                    onChange={(color) => onChange("collabProfileColor", color)}
                />
            </div>
            <CursorLabelToggle
                value={settings.collabCursorLabel}
                onChange={(mode) => onChange("collabCursorLabel", mode)}
            />
            {error !== null && <div className="panel-hint">{error}</div>}
            <div
                className="panel-hint"
                title={uid ? `Your collab ID: ${uid}` : undefined}
            >
                {identity === null
                    ? "Your collab ID tells you apart from mappers with the same name."
                    : identity.persistent
                      ? `Your collab ID: #${shortUid(uid)} — it tells you apart from mappers with the same name.`
                      : `Temporary collab ID #${shortUid(uid)}: another Hiro on this computer uses your usual one.`}
            </div>
        </section>
    );
}
