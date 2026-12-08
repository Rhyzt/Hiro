import { useEffect, useRef, useState } from "react";
import { createFrameThrottle, type FrameThrottle } from "../core/frameThrottle";

// At most one `run` per animation frame (latest value wins); the pending
// call is dropped on unmount
export function useFrameThrottle<T>(run: (value: T) => void): FrameThrottle<T> {
    const runRef = useRef(run);
    runRef.current = run;
    const [throttle] = useState(() =>
        createFrameThrottle<T>((value) => runRef.current(value)),
    );
    useEffect(() => () => throttle.cancel(), [throttle]);
    return throttle;
}
