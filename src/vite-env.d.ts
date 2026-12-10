/// <reference types="vite/client" />

interface ImportMetaEnv {
    // "1" in collab test builds (see src/app/collabBuild.ts)
    readonly VITE_HIRO_COLLAB?: string;
}
