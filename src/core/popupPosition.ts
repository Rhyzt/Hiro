// Placement of fixed-position popups (context menus, toolbars) so they always
// stay inside the viewport.

export const POPUP_VIEWPORT_MARGIN = 8;

export interface PopupPoint {
    x: number;
    y: number;
}

export interface PopupPlacementInput {
    // Anchor point in viewport coordinates (e.g. the right-click position)
    x: number;
    y: number;
    // Measured popup size
    width: number;
    height: number;
    viewportWidth: number;
    viewportHeight: number;
    margin?: number;
    // Open towards the opposite side of the anchor when the popup doesn't
    // fit (like a native context menu). False only pushes it back inside.
    flip?: boolean;
}

function placeAxis(
    anchor: number,
    size: number,
    viewport: number,
    margin: number,
    flip: boolean,
): number {
    let pos = anchor;
    if (flip && anchor + size + margin > viewport) {
        pos = anchor - size;
    }
    const max = viewport - size - margin;
    // Popup larger than the viewport: keep its start visible
    if (max < margin) return margin;
    return Math.max(margin, Math.min(pos, max));
}

// Top-left corner for a popup anchored at (x, y)
export function placePopup(input: PopupPlacementInput): PopupPoint {
    const margin = input.margin ?? POPUP_VIEWPORT_MARGIN;
    const flip = input.flip ?? true;
    return {
        x: placeAxis(input.x, input.width, input.viewportWidth, margin, flip),
        y: placeAxis(input.y, input.height, input.viewportHeight, margin, flip),
    };
}
