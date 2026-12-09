// Values written into a single line of a chart file. A CR/LF (or any other
// control character) inside a title, tag or sample name would end the line
// early and let the rest be read as new keys or sections, e.g. a .qua title
// "x\n[Events]" exported to .osu. Writers pass every free-text value through
// this so a value always stays one value.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

export function singleLine(value: string): string {
    return value.replace(CONTROL_CHARS, "");
}
