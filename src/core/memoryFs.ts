import type { FileOps } from "./saveMap";

// In-memory disk for tests. If failAt is set, the N-th operation throws,
// which simulates the app dying at that exact moment.
export class MemoryFs implements FileOps {
    files = new Map<string, string>();
    count = 0;
    failAt: number | null = null;

    private tick(): void {
        this.count++;
        if (this.failAt !== null && this.count === this.failAt) {
            throw new Error("simulated crash");
        }
    }

    async exists(path: string): Promise<boolean> {
        this.tick();
        return this.files.has(path);
    }

    async makeDir(_path: string): Promise<void> {
        this.tick();
    }

    async list(dir: string): Promise<string[]> {
        this.tick();
        const prefix = `${dir}/`;
        return [...this.files.keys()]
            .filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
            .map((p) => p.slice(prefix.length));
    }

    async readText(path: string): Promise<string> {
        this.tick();
        const text = this.files.get(path);
        if (text === undefined) throw new Error(`missing: ${path}`);
        return text;
    }

    async writeText(path: string, content: string): Promise<void> {
        this.tick();
        this.files.set(path, content);
    }

    async copy(from: string, to: string): Promise<void> {
        this.tick();
        const text = this.files.get(from);
        if (text === undefined) throw new Error(`missing: ${from}`);
        this.files.set(to, text);
    }

    async rename(from: string, to: string): Promise<void> {
        this.tick();
        const text = this.files.get(from);
        if (text === undefined) throw new Error(`missing: ${from}`);
        this.files.set(to, text);
        this.files.delete(from);
    }

    async remove(path: string): Promise<void> {
        this.tick();
        this.files.delete(path);
    }
}