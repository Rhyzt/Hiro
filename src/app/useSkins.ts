import {
    useEffect,
    useMemo,
    useRef,
    useState,
    type ComponentProps,
    type Dispatch,
    type RefObject,
    type SetStateAction,
} from "react";
import {
    fillSkinIniColumnWidths,
    resolveSkinColumnWidth,
    setSkinColumnWidth,
    type Settings,
} from "../core/settings";
import {
    BUILTIN_SKINS,
    collectSkinAssetPaths,
    DEFAULT_EDITOR_SKIN_ID,
    DEFAULT_REFERENCE_SKIN_ID,
    findSkinById,
    INHERIT_SKIN_ID,
    judgementLineVisible,
    resolveContextSkin,
    type HiroSkin,
} from "../core/skin";
import { autoLaneWidth } from "../core/view";
import {
    deleteUserSkin,
    listUserSkins,
    loadSkinAtlas,
    saveUserSkin,
    type LoadedSkinAtlas,
} from "../platform/skinStore";
import type { SkinRenderContext } from "../render/skinDraw";
import type { SkinsModal } from "../ui/SkinsModal";

export interface UseSkinsOptions {
    settings: Settings;
    setSettings: Dispatch<SetStateAction<Settings>>;
    activeKeyCount: number;
    referenceKeyCount?: number;
    // Last width (px) of the editor's playfield pane (undefined: not shown yet)
    editorPaneWidthRef: RefObject<number | undefined>;
}

export function useSkins({
    settings,
    setSettings,
    activeKeyCount,
    referenceKeyCount,
    editorPaneWidthRef,
}: UseSkinsOptions) {
    const [skinsOpen, setSkinsOpen] = useState(false);
    const skinsOpenRef = useRef(skinsOpen);
    skinsOpenRef.current = skinsOpen;

    const [userSkins, setUserSkins] = useState<HiroSkin[]>([]);
    const [skinAtlases, setSkinAtlases] = useState<
        ReadonlyMap<string, LoadedSkinAtlas>
    >(() => new Map());
    const skinAtlasesRef = useRef(new Map<string, LoadedSkinAtlas>());
    const loadingAtlasesRef = useRef<Set<string>>(new Set());
    const skinAtlasSigsRef = useRef(new Map<string, string>());

    const allSkins = useMemo<HiroSkin[]>(
        () => [...BUILTIN_SKINS, ...userSkins],
        [userSkins],
    );

    const editorSkin = useMemo(
        () =>
            findSkinById(
                allSkins,
                settings.editorSkinId,
                DEFAULT_EDITOR_SKIN_ID,
            ),
        [allSkins, settings.editorSkinId],
    );

    const playtestSkin = useMemo(
        () =>
            resolveContextSkin(
                allSkins,
                settings.playtestSkinId,
                editorSkin.id,
                DEFAULT_EDITOR_SKIN_ID,
            ),
        [allSkins, settings.playtestSkinId, editorSkin.id],
    );

    const referenceSkin = useMemo(
        () =>
            resolveContextSkin(
                allSkins,
                settings.referenceSkinId,
                editorSkin.id,
                DEFAULT_REFERENCE_SKIN_ID,
            ),
        [allSkins, settings.referenceSkinId, editorSkin.id],
    );

    const editorSkinCtx = useMemo<SkinRenderContext>(
        () => ({
            skin: editorSkin,
            images: skinAtlases.get(editorSkin.id)?.images,
        }),
        [editorSkin, skinAtlases],
    );

    const playtestSkinCtx = useMemo<SkinRenderContext>(
        () => ({
            skin: playtestSkin,
            images: skinAtlases.get(playtestSkin.id)?.images,
        }),
        [playtestSkin, skinAtlases],
    );

    const referenceSkinCtx = useMemo<SkinRenderContext>(
        () => ({
            skin: referenceSkin,
            images: skinAtlases.get(referenceSkin.id)?.images,
        }),
        [referenceSkin, skinAtlases],
    );

    const editorLaneWidth = useMemo(
        () =>
            resolveSkinColumnWidth(
                settings.skinColumnWidths,
                editorSkin.id,
                activeKeyCount,
            ),
        [settings.skinColumnWidths, editorSkin.id, activeKeyCount],
    );

    const playtestLaneWidth = useMemo(
        () =>
            resolveSkinColumnWidth(
                settings.skinColumnWidths,
                playtestSkin.id,
                activeKeyCount,
            ),
        [settings.skinColumnWidths, playtestSkin.id, activeKeyCount],
    );

    const playtestJudgementLine = judgementLineVisible(
        settings.playtestJudgementLine,
        playtestSkin,
        activeKeyCount,
    );

    const referenceLaneWidth = useMemo(
        () =>
            referenceKeyCount !== undefined
                ? resolveSkinColumnWidth(
                      settings.skinColumnWidths,
                      referenceSkin.id,
                      referenceKeyCount,
                  )
                : undefined,
        [settings.skinColumnWidths, referenceSkin.id, referenceKeyCount],
    );

    // Load user-created & imported native skins from appDataDir()/skins
    useEffect(() => {
        let cancelled = false;
        void listUserSkins()
            .then((list) => {
                if (!cancelled) setUserSkins(list);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, []);

    // Keep sprite atlases loaded for any active skin that references image assets
    useEffect(() => {
        const needed = new Map<string, { skin: HiroSkin; sig: string }>();
        for (const s of [editorSkin, playtestSkin, referenceSkin]) {
            const paths = collectSkinAssetPaths(s);
            if (paths.length > 0) {
                needed.set(s.id, { skin: s, sig: paths.join("|") });
            }
        }

        let mutated = false;
        for (const [id, atlas] of [...skinAtlasesRef.current.entries()]) {
            const req = needed.get(id);
            if (!req || skinAtlasSigsRef.current.get(id) !== req.sig) {
                atlas.dispose();
                skinAtlasesRef.current.delete(id);
                skinAtlasSigsRef.current.delete(id);
                mutated = true;
            }
        }
        if (mutated) {
            setSkinAtlases(new Map(skinAtlasesRef.current));
        }

        for (const [id, { skin, sig }] of needed.entries()) {
            const loadKey = `${id}|${sig}`;
            if (
                skinAtlasesRef.current.has(id) ||
                loadingAtlasesRef.current.has(loadKey)
            ) {
                continue;
            }
            loadingAtlasesRef.current.add(loadKey);
            void loadSkinAtlas(skin)
                .then((atlas) => {
                    loadingAtlasesRef.current.delete(loadKey);
                    skinAtlasesRef.current.get(id)?.dispose();
                    skinAtlasesRef.current.set(id, atlas);
                    skinAtlasSigsRef.current.set(id, sig);
                    setSkinAtlases(new Map(skinAtlasesRef.current));
                })
                .catch(() => {
                    loadingAtlasesRef.current.delete(loadKey);
                });
        }
    }, [editorSkin, playtestSkin, referenceSkin]);

    // Release all decoded skin sprite Object URLs on app unmount
    useEffect(() => {
        return () => {
            for (const atlas of skinAtlasesRef.current.values()) {
                atlas.dispose();
            }
            skinAtlasesRef.current.clear();
        };
    }, []);

    async function handleSaveSkin(skin: HiroSkin) {
        await saveUserSkin(skin);
        setUserSkins((prev) => {
            const idx = prev.findIndex((s) => s.id === skin.id);
            const next =
                idx === -1
                    ? [...prev, skin]
                    : prev.map((s) => (s.id === skin.id ? skin : s));
            return next.sort((a, b) =>
                a.name.localeCompare(b.name, undefined, {
                    numeric: true,
                    sensitivity: "base",
                }),
            );
        });
    }

    async function handleDeleteSkin(skinId: string) {
        await deleteUserSkin(skinId);
        skinAtlasesRef.current.get(skinId)?.dispose();
        skinAtlasesRef.current.delete(skinId);
        skinAtlasSigsRef.current.delete(skinId);
        setSkinAtlases(new Map(skinAtlasesRef.current));
        setUserSkins((prev) => prev.filter((s) => s.id !== skinId));
        setSettings((prev) => {
            const nextWidths = { ...prev.skinColumnWidths };
            delete nextWidths[skinId];
            return {
                ...prev,
                skinColumnWidths: nextWidths,
                editorSkinId:
                    prev.editorSkinId === skinId
                        ? DEFAULT_EDITOR_SKIN_ID
                        : prev.editorSkinId,
                playtestSkinId:
                    prev.playtestSkinId === skinId
                        ? INHERIT_SKIN_ID
                        : prev.playtestSkinId,
                referenceSkinId:
                    prev.referenceSkinId === skinId
                        ? DEFAULT_REFERENCE_SKIN_ID
                        : prev.referenceSkinId,
            };
        });
    }

    function handleImportedSkins(imported: HiroSkin[]) {
        setUserSkins((prev) => {
            const map = new Map(prev.map((s) => [s.id, s]));
            for (const s of imported) map.set(s.id, s);
            return [...map.values()].sort((a, b) =>
                a.name.localeCompare(b.name, undefined, {
                    numeric: true,
                    sensitivity: "base",
                }),
            );
        });
        setSettings((prev) => ({
            ...prev,
            skinColumnWidths: fillSkinIniColumnWidths(
                prev.skinColumnWidths,
                imported,
            ),
        }));
    }

    const skinsModalProps: ComponentProps<typeof SkinsModal> = {
        allSkins,
        editorSkinId: settings.editorSkinId,
        playtestSkinId: settings.playtestSkinId,
        referenceSkinId: settings.referenceSkinId,
        activeKeyCount,
        upscroll: settings.upscroll,
        loadedAtlases: skinAtlases,
        skinColumnWidths: settings.skinColumnWidths,
        autoColumnWidth: (keyCount) =>
            autoLaneWidth(editorPaneWidthRef.current, keyCount),
        onChangeSkinColumnWidth: (skinId, keyCount, widthPx) =>
            setSettings((prev) => ({
                ...prev,
                skinColumnWidths: setSkinColumnWidth(
                    prev.skinColumnWidths,
                    skinId,
                    keyCount,
                    widthPx,
                ),
            })),
        onAssignEditor: (id) =>
            setSettings((prev) =>
                prev.editorSkinId === id ? prev : { ...prev, editorSkinId: id },
            ),
        onAssignPlaytest: (id) =>
            setSettings((prev) =>
                prev.playtestSkinId === id
                    ? prev
                    : { ...prev, playtestSkinId: id },
            ),
        onAssignReference: (id) =>
            setSettings((prev) =>
                prev.referenceSkinId === id
                    ? prev
                    : { ...prev, referenceSkinId: id },
            ),
        onSaveSkin: handleSaveSkin,
        onDeleteSkin: handleDeleteSkin,
        onImportedSkins: handleImportedSkins,
        onClose: () => setSkinsOpen(false),
    };

    return {
        skinsOpen,
        setSkinsOpen,
        isSkinsOpen: () => skinsOpenRef.current,
        allSkins,
        editorSkinCtx,
        playtestSkinCtx,
        referenceSkinCtx,
        editorLaneWidth,
        playtestLaneWidth,
        playtestJudgementLine,
        referenceLaneWidth,
        skinsModalProps,
    };
}
