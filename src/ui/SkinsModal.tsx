import { useEffect, useId, useMemo, useRef, useState } from "react";
import { message, open } from "@tauri-apps/plugin-dialog";
import { confirmDialog } from "../app/confirmDialog";
import {
    applySkinIniLayouts,
    clampNoteHeightScale,
    collectSkinAssetPaths,
    createCustomNativeSkin,
    MAX_NOTE_HEIGHT_SCALE,
    MAX_STAGE_LIGHT_FRAMES,
    MIN_NOTE_HEIGHT_SCALE,
    setSkinKeymodeFlipLnTail,
    setSkinKeymodeLnBodyStyle,
    setSkinLaneSprite,
    setSkinStageLight,
    skinSupportsKeymode,
    supportedKeymodesLabel,
    type HiroSkin,
    type LnBodyStyle,
    type SkinLaneColor,
    type SkinNoteShape,
    type SkinSpriteSlot,
    type SkinStageLight,
    type SpriteApplyScope,
} from "../core/skin";
import {
    importOsuSkin,
    importSkinAsset,
    loadSkinAtlas,
    readSkinIniLayouts,
    skinFolderDir,
    skinsRootDir,
    type LoadedSkinAtlas,
} from "../platform/skinStore";
import { openInFileManager, tauriFs } from "../platform/tauriFs";
import { drawSkinPreview } from "../render/skinDraw";
import { Modal } from "./Modal";
import { CheckIcon, CloseIcon } from "./commonIcons";
import {
    MAX_COLUMN_WIDTH,
    MIN_COLUMN_WIDTH,
    resolveSkinColumnWidth,
    skinIniColumnWidth,
    type SkinColumnWidthMap,
} from "../core/settings";

const PREVIEW_KEYMODES = [4, 5, 6, 7, 8, 9];
const ALL_KEYMODES = Array.from({ length: 18 }, (_, i) => i + 1);

const NOTE_SHAPES: readonly { id: SkinNoteShape; label: string }[] = [
    { id: "bar", label: "Bar" },
    { id: "rounded", label: "Rounded" },
    { id: "circle", label: "Circle" },
];

const SPRITE_SLOTS: readonly { slot: SkinSpriteSlot; label: string }[] = [
    { slot: "note", label: "Rice Note" },
    { slot: "lnHead", label: "LN Head" },
    { slot: "lnBody", label: "LN Body" },
    { slot: "lnTail", label: "LN Tail" },
    { slot: "key", label: "Receptor (Up)" },
    { slot: "keyDown", label: "Receptor (Down)" },
];

const LN_BODY_STYLES: readonly {
    id: LnBodyStyle;
    label: string;
    tip: string;
}[] = [
    {
        id: 0,
        label: "Stretch (0)",
        tip: "Stretches the LN body image vertically between head and tail",
    },
    {
        id: 1,
        label: "Tail → Head (1)",
        tip: "Tiles from tail toward head (Percy LN compatible)",
    },
    {
        id: 2,
        label: "Head → Tail (2)",
        tip: "Tiles from head toward tail",
    },
];

interface SkinsModalProps {
    allSkins: readonly HiroSkin[];
    editorSkinId: string;
    playtestSkinId: string;
    referenceSkinId: string;
    activeKeyCount: number;
    upscroll: boolean;
    loadedAtlases: ReadonlyMap<string, LoadedSkinAtlas>;
    skinColumnWidths: Readonly<SkinColumnWidthMap>;
    // Column width (px) the playfield uses for a keymode set to Auto
    autoColumnWidth: (keyCount: number) => number;
    onChangeSkinColumnWidth: (
        skinId: string,
        keyCount: number,
        widthPx: number | null,
    ) => void;
    onAssignEditor: (skinId: string) => void;
    onAssignPlaytest: (skinId: string) => void;
    onAssignReference: (skinId: string) => void;
    onSaveSkin: (skin: HiroSkin) => Promise<void>;
    onDeleteSkin: (skinId: string) => Promise<void>;
    onImportedSkins: (skins: HiroSkin[]) => void;
    onClose: () => void;
}

function resolutionBadge(skin: HiroSkin): string {
    if (skin.kind === "builtin") return "Built-in";
    if (skin.kind === "native") return "Custom";
    return skin.resolution === "hd" ? "osu! @2x" : "osu! SD";
}

function shortAssetName(rel?: string): string {
    if (!rel) return "Default";
    const base = rel.split("/").pop() ?? rel;
    return base.replace(/^\d+_/, "");
}

function stageLightName(light?: SkinStageLight): string {
    if (!light) return "Default";
    if (light.frames.length === 0) return "None";
    const first = shortAssetName(light.frames[0]);
    return light.frames.length === 1
        ? first
        : `${light.frames.length} images: ${first}…`;
}

export function SkinsModal({
    allSkins,
    editorSkinId,
    playtestSkinId,
    referenceSkinId,
    activeKeyCount,
    upscroll,
    loadedAtlases,
    skinColumnWidths,
    autoColumnWidth,
    onChangeSkinColumnWidth,
    onAssignEditor,
    onAssignPlaytest,
    onAssignReference,
    onSaveSkin,
    onDeleteSkin,
    onImportedSkins,
    onClose,
}: SkinsModalProps) {
    const labelId = useId();
    const [selectedId, setSelectedId] = useState<string>(editorSkinId);
    const [previewKeys, setPreviewKeys] = useState<number>(activeKeyCount);
    const [editTab, setEditTab] = useState<"images" | "vector">("images");
    const [editLane, setEditLane] = useState<number>(0);
    const [applyScope, setApplyScope] = useState<SpriteApplyScope>("mirror");
    const [draft, setDraft] = useState<HiroSkin | null>(null);
    const [importing, setImporting] = useState(false);
    const [saving, setSaving] = useState(false);
    const [statusMsg, setStatusMsg] = useState<string | null>(null);
    const [tempAtlas, setTempAtlas] = useState<{
        sig: string;
        atlas: LoadedSkinAtlas;
    } | null>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const selectedSkin = useMemo(
        () => allSkins.find((s) => s.id === selectedId) ?? allSkins[0],
        [allSkins, selectedId],
    );

    // Keep editLane within bounds when previewKeys changes
    useEffect(() => {
        setEditLane((prev) => Math.min(prev, Math.max(0, previewKeys - 1)));
    }, [previewKeys]);

    // Sync editable draft whenever user switches or updates the selected skin
    useEffect(() => {
        if (!selectedSkin || selectedSkin.kind === "builtin") {
            setDraft(null);
            return;
        }
        setDraft({
            ...selectedSkin,
            palette: {
                lane1: { ...selectedSkin.palette.lane1 },
                lane2: { ...selectedSkin.palette.lane2 },
                laneS: { ...selectedSkin.palette.laneS },
            },
            keymodes: { ...selectedSkin.keymodes },
        });
        if (selectedSkin.kind === "imported") {
            setEditTab("images");
        }
    }, [selectedSkin]);

    const previewSkin = draft ?? selectedSkin;
    const previewAssetPaths = useMemo(
        () => (previewSkin ? collectSkinAssetPaths(previewSkin) : []),
        [previewSkin],
    );
    const previewAssetSig = useMemo(
        () =>
            previewSkin
                ? `${previewSkin.id}|${previewAssetPaths.join("|")}`
                : "",
        [previewSkin, previewAssetPaths],
    );

    const existingAtlas = previewSkin
        ? loadedAtlases.get(previewSkin.id)
        : undefined;
    const existingCoversAll = useMemo(() => {
        if (!existingAtlas) return false;
        return previewAssetPaths.every((p) => existingAtlas.images.has(p));
    }, [existingAtlas, previewAssetPaths]);

    // Load preview sprite atlas whenever previewSkin has assets not already in loadedAtlases
    useEffect(() => {
        if (
            !previewSkin ||
            previewAssetPaths.length === 0 ||
            existingCoversAll
        ) {
            setTempAtlas((prev) => {
                prev?.atlas.dispose();
                return null;
            });
            return;
        }
        let cancelled = false;
        let loaded: LoadedSkinAtlas | null = null;
        void loadSkinAtlas(previewSkin).then((atlas) => {
            if (cancelled) {
                atlas.dispose();
                return;
            }
            loaded = atlas;
            setTempAtlas((prev) => {
                prev?.atlas.dispose();
                return { sig: previewAssetSig, atlas };
            });
        });
        return () => {
            cancelled = true;
            loaded?.dispose();
        };
    }, [
        previewSkin,
        previewAssetPaths.length,
        previewAssetSig,
        existingCoversAll,
    ]);

    const previewAtlas = existingCoversAll
        ? existingAtlas
        : tempAtlas && tempAtlas.sig === previewAssetSig
          ? tempAtlas.atlas
          : existingAtlas;
    const previewImages = previewAtlas?.images;
    // Only flag sprites the preview skin still references
    const previewOversized = useMemo(() => {
        if (!previewAtlas) return [];
        const used = new Set(previewAssetPaths);
        return previewAtlas.oversized.filter((o) => used.has(o.assetRel));
    }, [previewAtlas, previewAssetPaths]);

    // Render live canvas preview
    useEffect(() => {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx || !previewSkin) return;

        const width = 340;
        const height = 164;
        const dpr = window.devicePixelRatio || 1;
        const pixelW = Math.round(width * dpr);
        const pixelH = Math.round(height * dpr);
        if (canvas.width !== pixelW || canvas.height !== pixelH) {
            canvas.width = pixelW;
            canvas.height = pixelH;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        drawSkinPreview(
            ctx,
            {
                skin: previewSkin,
                images: previewImages,
            },
            previewKeys,
            width,
            height,
            upscroll,
        );
    }, [previewSkin, previewImages, previewKeys, upscroll]);

    const previewKeyOptions = useMemo(() => {
        const set = new Set(PREVIEW_KEYMODES);
        set.add(activeKeyCount);
        return [...set].sort((a, b) => a - b);
    }, [activeKeyCount]);

    const draftDirty = useMemo(() => {
        if (!draft || !selectedSkin || selectedSkin.kind === "builtin") {
            return false;
        }
        return JSON.stringify(draft) !== JSON.stringify(selectedSkin);
    }, [draft, selectedSkin]);

    function pickOsuSkin(directory: boolean): Promise<string | null> {
        return open({
            directory,
            ...(directory
                ? {}
                : {
                      filters: [
                          {
                              name: "osu! skin archive",
                              extensions: ["osk", "zip"],
                          },
                      ],
                  }),
        });
    }

    async function runImport(directory: boolean) {
        const picked = await pickOsuSkin(directory);
        if (picked === null) return;

        setImporting(true);
        setStatusMsg(null);
        try {
            const results = await importOsuSkin(picked);
            if (results.length === 0) {
                setStatusMsg("No usable mania skins were extracted.");
                return;
            }
            const skins = results.map((r) => r.skin);
            onImportedSkins(skins);
            const preferred =
                results.find((r) => r.resolution === "hd") ?? results[0];
            setSelectedId(preferred.id);

            const summary = results
                .map(
                    (r) =>
                        `${r.name} (${r.keymodes.map((k) => `${k}K`).join("/")}, ${r.assetCount} assets)`,
                )
                .join(" • ");
            setStatusMsg(
                results.length > 1
                    ? `Converted 2 resolution variants: ${summary}`
                    : `Converted: ${summary}`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Skin Import",
                kind: "error",
            });
        } finally {
            setImporting(false);
        }
    }

    // For skins imported before Hiro kept the skin.ini values
    async function handleReadSkinIni(directory: boolean) {
        if (!draft) return;
        const picked = await pickOsuSkin(directory);
        if (picked === null) return;

        setSaving(true);
        setStatusMsg(null);
        try {
            const layouts = await readSkinIniLayouts(picked, draft);
            const matched = Object.values(draft.keymodes)
                .map((km) => km.keyCount)
                .filter((k) => layouts[k] !== undefined);
            if (matched.length === 0) {
                setStatusMsg(
                    "That skin.ini has no column widths, judgement line or key light for this skin's keymodes.",
                );
                return;
            }
            const updated = applySkinIniLayouts(draft, layouts);
            setDraft(updated);
            await onSaveSkin(updated);
            // Same as a new import: only fills the widths that are on Auto
            onImportedSkins([updated]);
            setStatusMsg(
                `Read skin.ini for ${matched.map((k) => `${k}K`).join("/")}. Column widths you had set were kept.`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Skin Import",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleCreateNative(base?: HiroSkin) {
        const existingIds = new Set(allSkins.map((s) => s.id));
        const baseName = base ? `${base.name} Copy` : "Custom Skin";
        const created = createCustomNativeSkin(baseName, existingIds, base);
        setSaving(true);
        try {
            await onSaveSkin(created);
            setSelectedId(created.id);
            setEditTab("images");
            setStatusMsg(
                `Created "${created.name}". Pick custom images or edit vector style below.`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handlePickSlotImage(slot: SkinSpriteSlot) {
        if (!draft) return;
        const picked = await open({
            filters: [
                {
                    name: "Images",
                    extensions: ["png", "jpg", "jpeg", "webp"],
                },
            ],
        });
        if (picked === null) return;

        setSaving(true);
        try {
            const assetRel = await importSkinAsset(
                draft.id,
                picked,
                `${previewKeys}k_k${editLane + 1}_${slot}`,
            );
            const updated = setSkinLaneSprite(
                draft,
                previewKeys,
                editLane,
                slot,
                assetRel,
                applyScope,
            );
            setDraft(updated);
            await onSaveSkin(updated);
            setStatusMsg(
                `Assigned ${shortAssetName(assetRel)} to ${previewKeys}K (${applyScope}).`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Skin Image",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleClearSlotImage(slot: SkinSpriteSlot) {
        if (!draft) return;
        setSaving(true);
        try {
            const updated = setSkinLaneSprite(
                draft,
                previewKeys,
                editLane,
                slot,
                undefined,
                applyScope,
            );
            setDraft(updated);
            await onSaveSkin(updated);
            setStatusMsg(
                `Cleared ${slot} image on ${previewKeys}K (${applyScope}).`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    // undefined: back to Hiro's own light; no frames: no light
    async function saveStageLight(
        base: HiroSkin,
        stageLight: SkinStageLight | undefined,
        status: string,
    ) {
        const updated = setSkinStageLight(base, previewKeys, stageLight);
        setDraft(updated);
        await onSaveSkin(updated);
        setStatusMsg(status);
    }

    async function handlePickStageLight() {
        if (!draft) return;
        const picked = await open({
            multiple: true,
            filters: [
                {
                    name: "Images",
                    extensions: ["png", "jpg", "jpeg", "webp"],
                },
            ],
        });
        if (picked === null || picked.length === 0) return;
        // Several images are an animation, in the order of their names
        const files = [...picked]
            .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
            .slice(0, MAX_STAGE_LIGHT_FRAMES);

        setSaving(true);
        try {
            const frames: string[] = [];
            for (const file of files) {
                frames.push(
                    await importSkinAsset(
                        draft.id,
                        file,
                        `${previewKeys}k_light_${frames.length}`,
                    ),
                );
            }
            await saveStageLight(
                draft,
                { frames },
                picked.length > files.length
                    ? `Set the ${previewKeys}K key light with the first ${files.length} images (the limit).`
                    : `Set the ${previewKeys}K key light (${files.length === 1 ? "1 image" : `${files.length} images`}).`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro — Skin Image",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleResetStageLight(none: boolean) {
        if (!draft) return;
        setSaving(true);
        try {
            await saveStageLight(
                draft,
                none ? { frames: [] } : undefined,
                none
                    ? `Turned off the ${previewKeys}K key light.`
                    : `Set the ${previewKeys}K key light to default.`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleChangeLnBodyStyle(style: LnBodyStyle) {
        if (!draft) return;
        setSaving(true);
        try {
            const updated = setSkinKeymodeLnBodyStyle(
                draft,
                previewKeys,
                style,
            );
            setDraft(updated);
            await onSaveSkin(updated);
            setStatusMsg(`Set ${previewKeys}K LN body style to ${style}.`);
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleToggleFlipLnTail(flipped: boolean) {
        if (!draft) return;
        setSaving(true);
        try {
            const updated = setSkinKeymodeFlipLnTail(
                draft,
                previewKeys,
                flipped,
            );
            setDraft(updated);
            await onSaveSkin(updated);
            setStatusMsg(
                `${flipped ? "Enabled" : "Disabled"} LN tail flip on ${previewKeys}K.`,
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    async function handleSaveDraft() {
        if (!draft) return;
        const clean: HiroSkin = {
            ...draft,
            name: draft.name.trim() || draft.id,
        };
        setSaving(true);
        try {
            await onSaveSkin(clean);
            setStatusMsg(`Saved "${clean.name}".`);
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    // skinId: one skin's folder; null: the skins folder itself
    async function handleOpenFolder(skinId: string | null) {
        try {
            const root = await skinsRootDir();
            await tauriFs.makeDir(root);
            await openInFileManager(
                skinId === null ? root : await skinFolderDir(skinId),
            );
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        }
    }

    async function handleDelete() {
        if (!selectedSkin || selectedSkin.kind === "builtin") return;
        const confirmed = await confirmDialog(
            `Delete skin "${selectedSkin.name}" from Hiro? This removes its files in Hiro's skins folder.`,
            { title: "Delete Skin", okLabel: "Delete", danger: true },
        );
        if (!confirmed) return;

        setSaving(true);
        try {
            const removedId = selectedSkin.id;
            await onDeleteSkin(removedId);
            setSelectedId(allSkins[0]?.id ?? "");
            setStatusMsg(`Deleted "${selectedSkin.name}".`);
        } catch (e) {
            await message(e instanceof Error ? e.message : String(e), {
                title: "Hiro",
                kind: "error",
            });
        } finally {
            setSaving(false);
        }
    }

    function updatePaletteColor(
        role: "lane1" | "lane2" | "laneS",
        field: keyof SkinLaneColor,
        hex: string,
    ) {
        setDraft((prev) => {
            if (!prev) return prev;
            return {
                ...prev,
                palette: {
                    ...prev.palette,
                    [role]: {
                        ...prev.palette[role],
                        [field]: hex,
                    },
                },
            };
        });
    }

    const usesFallbackInPreview =
        previewSkin !== undefined &&
        !skinSupportsKeymode(previewSkin, previewKeys);
    const activeLaneSprites = draft?.keymodes[previewKeys]?.sprites?.[editLane];
    const activeStageLight = draft?.keymodes[previewKeys]?.stageLight;
    const activeLnBodyStyle: LnBodyStyle =
        draft?.keymodes[previewKeys]?.lnBodyStyle ?? 0;
    const activeFlipLnTail: boolean =
        draft?.keymodes[previewKeys]?.flipLnTail ??
        draft?.sourceFormat === "osu";

    const activeColumnWidth = previewSkin
        ? resolveSkinColumnWidth(skinColumnWidths, previewSkin.id, previewKeys)
        : undefined;
    const iniColumnWidth = previewSkin
        ? skinIniColumnWidth(previewSkin, previewKeys)
        : undefined;

    const columnWidthField = previewSkin && (
        <div className="field-row">
            <div className="field-header">
                <span id={`${labelId}-column-width`} className="field-label">
                    Column width ({previewKeys}K)
                </span>
                <div className="inline-row">
                    {iniColumnWidth !== undefined &&
                        iniColumnWidth !== activeColumnWidth && (
                            <button
                                type="button"
                                className="btn-compact"
                                title={`Use the column width of the osu! skin (${iniColumnWidth} px)`}
                                onClick={() =>
                                    onChangeSkinColumnWidth(
                                        previewSkin.id,
                                        previewKeys,
                                        iniColumnWidth,
                                    )
                                }
                            >
                                Use skin.ini width
                            </button>
                        )}
                    {activeColumnWidth !== undefined && (
                        <button
                            type="button"
                            className="btn-compact"
                            title="Reset column width to automatic sizing"
                            onClick={() =>
                                onChangeSkinColumnWidth(
                                    previewSkin.id,
                                    previewKeys,
                                    null,
                                )
                            }
                        >
                            Auto
                        </button>
                    )}
                    <span className="field-value">
                        {activeColumnWidth !== undefined
                            ? `${activeColumnWidth} px`
                            : "Auto"}
                    </span>
                </div>
            </div>
            <input
                type="range"
                aria-labelledby={`${labelId}-column-width`}
                aria-valuetext={
                    activeColumnWidth !== undefined
                        ? `${activeColumnWidth} px`
                        : `Auto, ${autoColumnWidth(previewKeys)} px`
                }
                min={MIN_COLUMN_WIDTH}
                max={MAX_COLUMN_WIDTH}
                step={1}
                value={activeColumnWidth ?? autoColumnWidth(previewKeys)}
                onChange={(e) =>
                    onChangeSkinColumnWidth(
                        previewSkin.id,
                        previewKeys,
                        Number(e.target.value),
                    )
                }
            />
        </div>
    );

    return (
        <Modal
            className="modal-card skins-modal"
            ariaLabel="Note skins"
            busy={importing}
            onClose={onClose}
        >
            <div className="section-header-row">
                <h3 className="batch-modal-title">Note Skins</h3>
                <div className="skins-header-actions">
                    <button
                        className="btn-compact"
                        disabled={importing || saving}
                        onClick={() => void runImport(false)}
                    >
                        {importing ? "Importing…" : "Import .osk…"}
                    </button>
                    <button
                        className="btn-compact"
                        disabled={importing || saving}
                        onClick={() => void runImport(true)}
                    >
                        Import folder…
                    </button>
                    <button
                        className="btn-compact"
                        disabled={importing || saving}
                        onClick={() => void handleCreateNative()}
                    >
                        + New custom
                    </button>
                    <button
                        className="btn-compact"
                        title="Open Hiro's skins folder in the file manager"
                        onClick={() => void handleOpenFolder(null)}
                    >
                        Open skins folder
                    </button>
                </div>
            </div>

            {statusMsg && <div className="panel-hint ok-hint">{statusMsg}</div>}

            {previewAtlas && previewOversized.length > 0 && (
                <div className="panel-hint active">
                    {previewOversized.length === 1
                        ? "1 sprite exceeds"
                        : `${previewOversized.length} sprites exceed`}{" "}
                    your GPU texture limit ({previewAtlas.maxTextureSize} px)
                    and {previewOversized.length === 1 ? "is" : "are"} drawn
                    from a downscaled copy to keep the editor smooth:{" "}
                    {previewOversized
                        .map(
                            (o) =>
                                `${o.assetRel.split("/").pop() ?? o.assetRel} (${o.width}×${o.height})`,
                        )
                        .join(", ")}
                    . Consider resizing {previewOversized.length === 1 ? "it" : "them"}{" "}
                    in the skin for full detail.
                </div>
            )}

            <div className="skins-layout">
                <div className="skins-list">
                    {allSkins.map((skin) => {
                        const tags: string[] = [];
                        if (editorSkinId === skin.id) tags.push("Ed");
                        if (playtestSkinId === skin.id) tags.push("PT");
                        if (referenceSkinId === skin.id) tags.push("Ref");

                        return (
                            <button
                                key={skin.id}
                                className={`skin-list-item${
                                    selectedSkin?.id === skin.id
                                        ? " active"
                                        : ""
                                }`}
                                onClick={() => setSelectedId(skin.id)}
                            >
                                <div className="skin-list-top">
                                    <span className="skin-list-name">
                                        {skin.name}
                                    </span>
                                    <span
                                        className={`pill ${
                                            skin.resolution === "hd"
                                                ? "accent"
                                                : "muted"
                                        }`}
                                    >
                                        {resolutionBadge(skin)}
                                    </span>
                                </div>
                                <div className="skin-list-sub">
                                    <span>{supportedKeymodesLabel(skin)}</span>
                                    {tags.length > 0 && (
                                        <span className="skin-slot-tags">
                                            {tags.join(" · ")}
                                        </span>
                                    )}
                                </div>
                            </button>
                        );
                    })}
                </div>

                {previewSkin && (
                    <div className="skins-detail">
                        <div className="skins-preview-box">
                            <div className="section-header-row">
                                <span className="section-title">Preview</span>
                                <div className="seg-inline">
                                    {previewKeyOptions.map((k) => (
                                        <button
                                            key={k}
                                            className={`btn-compact${
                                                previewKeys === k
                                                    ? " active-seg"
                                                    : ""
                                            }`}
                                            onClick={() => setPreviewKeys(k)}
                                        >
                                            {k}K
                                        </button>
                                    ))}
                                    <select
                                        aria-label="Keymode"
                                        className="skins-km-select"
                                        value={previewKeys}
                                        title="Preview / edit any keymode (1K–18K)"
                                        onChange={(e) =>
                                            setPreviewKeys(
                                                Number(e.target.value),
                                            )
                                        }
                                    >
                                        {ALL_KEYMODES.map((k) => (
                                            <option key={k} value={k}>
                                                {k}K
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            <canvas
                                ref={canvasRef}
                                className="skins-preview-canvas"
                                style={{ width: 340, height: 164 }}
                            />
                            {usesFallbackInPreview && (
                                <span className="side-pane-meta">
                                    No {previewKeys}K sprites in this skin —
                                    uses Hiro Default.
                                </span>
                            )}
                        </div>

                        <div className="skins-assign-row">
                            <button
                                className={`btn-compact${
                                    editorSkinId === previewSkin.id
                                        ? " active-seg"
                                        : ""
                                }`}
                                onClick={() => onAssignEditor(previewSkin.id)}
                            >
                                {editorSkinId === previewSkin.id ? (
                                    <>
                                        <CheckIcon size={12} className="icon-inline" />{" "}
                                        Editor
                                    </>
                                ) : (
                                    "Use in Editor"
                                )}
                            </button>
                            <button
                                className={`btn-compact${
                                    playtestSkinId === previewSkin.id
                                        ? " active-seg"
                                        : ""
                                }`}
                                onClick={() => onAssignPlaytest(previewSkin.id)}
                            >
                                {playtestSkinId === previewSkin.id ? (
                                    <>
                                        <CheckIcon size={12} className="icon-inline" />{" "}
                                        Playtest
                                    </>
                                ) : (
                                    "Playtest"
                                )}
                            </button>
                            <button
                                className={`btn-compact${
                                    referenceSkinId === previewSkin.id
                                        ? " active-seg"
                                        : ""
                                }`}
                                onClick={() =>
                                    onAssignReference(previewSkin.id)
                                }
                            >
                                {referenceSkinId === previewSkin.id ? (
                                    <>
                                        <CheckIcon size={12} className="icon-inline" />{" "}
                                        Reference
                                    </>
                                ) : (
                                    "Reference"
                                )}
                            </button>
                        </div>

                        {previewSkin.kind === "builtin" ? (
                            <>
                                <div className="panel-hint skins-builtin-bar">
                                    <span>
                                        Built-in preset ({previewSkin.noteShape}
                                        ). Duplicate it or click{" "}
                                        <strong>+ New custom</strong> to assign
                                        your own images or colors.
                                    </span>
                                    <button
                                        className="btn-compact"
                                        disabled={saving}
                                        onClick={() =>
                                            void handleCreateNative(previewSkin)
                                        }
                                    >
                                        Duplicate
                                    </button>
                                </div>
                                {columnWidthField}
                            </>
                        ) : (
                            draft && (
                                <div className="skins-editor-form">
                                    <label className="field-row">
                                        <span className="field-label">
                                            Skin name
                                        </span>
                                        <input
                                            type="text"
                                            value={draft.name}
                                            onChange={(e) =>
                                                setDraft({
                                                    ...draft,
                                                    name: e.target.value,
                                                })
                                            }
                                        />
                                    </label>

                                    {draft.kind === "native" && (
                                        <div className="sub-tabs">
                                            <button
                                                className={`sub-tab accent${
                                                    editTab === "images"
                                                        ? " active"
                                                        : ""
                                                }`}
                                                onClick={() =>
                                                    setEditTab("images")
                                                }
                                            >
                                                Custom Images ({previewKeys}
                                                K)
                                            </button>

                                            <button
                                                className={`sub-tab accent${
                                                    editTab === "vector"
                                                        ? " active"
                                                        : ""
                                                }`}
                                                onClick={() =>
                                                    setEditTab("vector")
                                                }
                                            >
                                                Vector &amp; Colors
                                            </button>
                                        </div>
                                    )}

                                    {editTab === "images" ? (
                                        <div className="skins-images-panel">
                                            <div className="skins-lane-bar">
                                                <div className="seg-inline">
                                                    {Array.from(
                                                        {
                                                            length: previewKeys,
                                                        },
                                                        (_, laneIdx) => (
                                                            <button
                                                                key={laneIdx}
                                                                className={`btn-compact${
                                                                    editLane ===
                                                                    laneIdx
                                                                        ? " active-seg"
                                                                        : ""
                                                                }`}
                                                                onClick={() =>
                                                                    setEditLane(
                                                                        laneIdx,
                                                                    )
                                                                }
                                                            >
                                                                K{laneIdx + 1}
                                                            </button>
                                                        ),
                                                    )}
                                                </div>

                                                <select
                                                    aria-label="Apply image to"
                                                    value={applyScope}
                                                    title="Which lanes receive the chosen image"
                                                    onChange={(e) =>
                                                        setApplyScope(
                                                            e.target
                                                                .value as SpriteApplyScope,
                                                        )
                                                    }
                                                >
                                                    <option value="single">
                                                        This lane (K
                                                        {editLane + 1})
                                                    </option>
                                                    <option value="mirror">
                                                        Mirror pair
                                                    </option>
                                                    <option value="all">
                                                        All {previewKeys}K lanes
                                                    </option>
                                                </select>
                                            </div>

                                            <div className="skins-slot-list">
                                                {SPRITE_SLOTS.map(
                                                    ({ slot, label }) => {
                                                        const current =
                                                            activeLaneSprites?.[
                                                                slot
                                                            ];
                                                        return (
                                                            <div
                                                                key={slot}
                                                                className="skins-slot-row"
                                                            >
                                                                <span className="skins-slot-label">
                                                                    {label}
                                                                </span>
                                                                <span
                                                                    className={`skins-slot-file${
                                                                        current
                                                                            ? " set"
                                                                            : ""
                                                                    }`}
                                                                    title={
                                                                        current ??
                                                                        "Uses vector fallback"
                                                                    }
                                                                >
                                                                    {shortAssetName(
                                                                        current,
                                                                    )}
                                                                </span>
                                                                <div className="seg-inline">
                                                                    <button
                                                                        className="btn-compact"
                                                                        disabled={
                                                                            saving
                                                                        }
                                                                        onClick={() =>
                                                                            void handlePickSlotImage(
                                                                                slot,
                                                                            )
                                                                        }
                                                                    >
                                                                        Pick…
                                                                    </button>
                                                                    {current && (
                                                                        <button
                                                                            className="btn-step danger-text"
                                                                            disabled={
                                                                                saving
                                                                            }
                                                                            title={`Clear ${label} image`}
                                                                            aria-label={`Clear ${label} image`}
                                                                            onClick={() =>
                                                                                void handleClearSlotImage(
                                                                                    slot,
                                                                                )
                                                                            }
                                                                        >
                                                                            <CloseIcon size={12} />
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    },
                                                )}
                                                <div
                                                    className="skins-slot-row"
                                                    title="Light behind the receptor of a pressed key, in Playtest and Showcase. Pick several images for an animation. Default is Hiro's beam, left out where the skin has a Receptor (Down) image."
                                                >
                                                    <span className="skins-slot-label">
                                                        Key Light (all lanes)
                                                    </span>
                                                    <span
                                                        className={`skins-slot-file${
                                                            activeStageLight
                                                                ? " set"
                                                                : ""
                                                        }`}
                                                    >
                                                        {stageLightName(
                                                            activeStageLight,
                                                        )}
                                                    </span>
                                                    <div className="seg-inline">
                                                        <button
                                                            className="btn-compact"
                                                            disabled={saving}
                                                            onClick={() =>
                                                                void handlePickStageLight()
                                                            }
                                                        >
                                                            Pick…
                                                        </button>
                                                        {activeStageLight?.frames
                                                            .length !== 0 && (
                                                            <button
                                                                className="btn-compact"
                                                                disabled={
                                                                    saving
                                                                }
                                                                title="No light when a key is pressed"
                                                                onClick={() =>
                                                                    void handleResetStageLight(
                                                                        true,
                                                                    )
                                                                }
                                                            >
                                                                None
                                                            </button>
                                                        )}
                                                        {activeStageLight && (
                                                            <button
                                                                className="btn-step danger-text"
                                                                disabled={
                                                                    saving
                                                                }
                                                                title="Back to the default light"
                                                                aria-label="Back to the default light"
                                                                onClick={() =>
                                                                    void handleResetStageLight(
                                                                        false,
                                                                    )
                                                                }
                                                            >
                                                                <CloseIcon size={12} />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="field-row">
                                                <span className="field-label">
                                                    LN Body Style
                                                    (NoteBodyStyle)
                                                </span>
                                                <div className="sub-tabs three">
                                                    {LN_BODY_STYLES.map(
                                                        (st) => (
                                                            <button
                                                                key={st.id}
                                                                className={`btn-compact${
                                                                    activeLnBodyStyle ===
                                                                    st.id
                                                                        ? " active-seg"
                                                                        : ""
                                                                }`}
                                                                title={st.tip}
                                                                disabled={
                                                                    saving
                                                                }
                                                                onClick={() =>
                                                                    void handleChangeLnBodyStyle(
                                                                        st.id,
                                                                    )
                                                                }
                                                            >
                                                                {st.label}
                                                            </button>
                                                        ),
                                                    )}
                                                </div>
                                            </div>

                                            <label className="check-row">
                                                <input
                                                    type="checkbox"
                                                    disabled={saving}
                                                    checked={activeFlipLnTail}
                                                    onChange={(e) =>
                                                        void handleToggleFlipLnTail(
                                                            e.target.checked,
                                                        )
                                                    }
                                                />
                                                <span>
                                                    Flip LN tail vertically
                                                    (osu!mania format)
                                                </span>
                                            </label>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="field-row">
                                                <span className="field-label">
                                                    Fallback vector shape
                                                </span>
                                                <div className="sub-tabs three">
                                                    {NOTE_SHAPES.map((sh) => (
                                                        <button
                                                            key={sh.id}
                                                            className={`btn-compact${
                                                                draft.noteShape ===
                                                                sh.id
                                                                    ? " active-seg"
                                                                    : ""
                                                            }`}
                                                            onClick={() =>
                                                                setDraft({
                                                                    ...draft,
                                                                    noteShape:
                                                                        sh.id,
                                                                })
                                                            }
                                                        >
                                                            {sh.label}
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>

                                            <div className="skins-color-grid">
                                                <span className="field-label">
                                                    Lane
                                                </span>
                                                <span id={`${labelId}-note`} className="field-label">
                                                    Note
                                                </span>
                                                <span id={`${labelId}-ln-body`} className="field-label">
                                                    LN Body
                                                </span>
                                                <span id={`${labelId}-ln-tail`} className="field-label">
                                                    LN Tail
                                                </span>

                                                {(
                                                    [
                                                        ["lane1", "Outer"],
                                                        ["lane2", "Inner"],
                                                        ["laneS", "Center"],
                                                    ] as const
                                                ).map(([role, label]) => (
                                                    <div
                                                        key={role}
                                                        className="skins-color-row"
                                                    >
                                                        <span id={`${labelId}-${role}`}>
                                                            {label}
                                                        </span>
                                                        <input
                                                            type="color"
                                                            aria-labelledby={`${labelId}-${role} ${labelId}-note`}
                                                            value={
                                                                draft.palette[
                                                                    role
                                                                ].note
                                                            }
                                                            onChange={(e) =>
                                                                updatePaletteColor(
                                                                    role,
                                                                    "note",
                                                                    e.target
                                                                        .value,
                                                                )
                                                            }
                                                        />
                                                        <input
                                                            type="color"
                                                            aria-labelledby={`${labelId}-${role} ${labelId}-ln-body`}
                                                            value={
                                                                draft.palette[
                                                                    role
                                                                ].lnBody
                                                            }
                                                            onChange={(e) =>
                                                                updatePaletteColor(
                                                                    role,
                                                                    "lnBody",
                                                                    e.target
                                                                        .value,
                                                                )
                                                            }
                                                        />
                                                        <input
                                                            type="color"
                                                            aria-labelledby={`${labelId}-${role} ${labelId}-ln-tail`}
                                                            value={
                                                                draft.palette[
                                                                    role
                                                                ].lnTail
                                                            }
                                                            onChange={(e) =>
                                                                updatePaletteColor(
                                                                    role,
                                                                    "lnTail",
                                                                    e.target
                                                                        .value,
                                                                )
                                                            }
                                                        />
                                                    </div>
                                                ))}
                                            </div>
                                        </>
                                    )}

                                    <div className="options-grid-2">
                                        <div className="field-row">
                                            <div className="field-header">
                                                <span id={`${labelId}-note-height`} className="field-label">
                                                    Note height scale
                                                </span>
                                                <span className="field-value">
                                                    {draft.noteHeightScale.toFixed(
                                                        2,
                                                    )}
                                                    x
                                                </span>
                                            </div>
                                            <input
                                                type="range"
                                                aria-labelledby={`${labelId}-note-height`}
                                                aria-valuetext={`${draft.noteHeightScale.toFixed(2)}x`}
                                                min={MIN_NOTE_HEIGHT_SCALE}
                                                max={MAX_NOTE_HEIGHT_SCALE}
                                                step={0.05}
                                                value={draft.noteHeightScale}
                                                onChange={(e) =>
                                                    setDraft({
                                                        ...draft,
                                                        noteHeightScale:
                                                            clampNoteHeightScale(
                                                                Number(
                                                                    e.target
                                                                        .value,
                                                                ),
                                                            ),
                                                    })
                                                }
                                            />
                                        </div>
                                        {columnWidthField}
                                    </div>

                                    {draft.kind === "imported" && (
                                        <>
                                            <span className="side-pane-meta">
                                                Converted from osu!{" "}
                                                {draft.author
                                                    ? `by ${draft.author}`
                                                    : ""}{" "}
                                                • Keymodes:{" "}
                                                {supportedKeymodesLabel(draft)}
                                            </span>
                                            <div
                                                className="inline-row"
                                                title="Reads the column widths, judgement line and key light from the original osu! skin, without importing it again"
                                            >
                                                <span className="field-label">
                                                    Read skin.ini from
                                                </span>
                                                <button
                                                    className="btn-compact"
                                                    disabled={saving}
                                                    onClick={() =>
                                                        void handleReadSkinIni(
                                                            false,
                                                        )
                                                    }
                                                >
                                                    .osk…
                                                </button>
                                                <button
                                                    className="btn-compact"
                                                    disabled={saving}
                                                    onClick={() =>
                                                        void handleReadSkinIni(
                                                            true,
                                                        )
                                                    }
                                                >
                                                    Folder…
                                                </button>
                                            </div>
                                        </>
                                    )}

                                    <div className="section-header-row">
                                        <div className="inline-row">
                                            <button
                                                className="btn-compact danger-text"
                                                disabled={saving}
                                                onClick={() =>
                                                    void handleDelete()
                                                }
                                            >
                                                Delete skin
                                            </button>
                                            <button
                                                className="btn-compact"
                                                title="Open this skin's folder in the file manager"
                                                onClick={() =>
                                                    void handleOpenFolder(
                                                        draft.id,
                                                    )
                                                }
                                            >
                                                Open folder
                                            </button>
                                        </div>
                                        <button
                                            className="btn-compact btn-primary"
                                            disabled={saving || !draftDirty}
                                            onClick={() =>
                                                void handleSaveDraft()
                                            }
                                        >
                                            {saving
                                                ? "Saving…"
                                                : "Save changes"}
                                        </button>
                                    </div>
                                </div>
                            )
                        )}
                    </div>
                )}
            </div>

            <div className="modal-actions">
                <button
                    className="btn-primary"
                    disabled={importing}
                    onClick={onClose}
                >
                    Done
                </button>
            </div>
        </Modal>
    );
}
