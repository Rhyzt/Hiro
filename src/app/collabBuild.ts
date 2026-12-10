// A collab test build (`npm run build:collab`, built with VITE_HIRO_COLLAB=1):
// an installable Hiro with the collaborative mapping commands, installed
// beside the stable Hiro (own name, identifier and data folder)
export const IS_COLLAB_TEST_BUILD = import.meta.env.VITE_HIRO_COLLAB === "1";

// The collab commands show in dev builds and in collab test builds only
export const COLLAB_COMMANDS_ENABLED =
    import.meta.env.DEV || IS_COLLAB_TEST_BUILD;
