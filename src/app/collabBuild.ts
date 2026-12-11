// A collab test build (`npm run build:collab`, built with VITE_HIRO_COLLAB=1):
// a Hiro installed beside the stable one (own name, identifier and data
// folder), to try sessions between two installs on one computer. It enables
// nothing extra: collab is part of every build.
export const IS_COLLAB_TEST_BUILD = import.meta.env.VITE_HIRO_COLLAB === "1";

// The loopback test mode (edits through the op pipeline, no network) is a
// development tool only
export const COLLAB_LOOPBACK_ENABLED = import.meta.env.DEV;
