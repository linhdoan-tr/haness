import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export interface DshLaunch {
    command: string;
    prefixArgs: string[];
    sourceDirectory?: string;
}

/** Resolve a local checkout independently of the task's working directory. */
export function resolveDshLaunch(config: Record<string, unknown> = {}): DshLaunch {
    const configuredCommand = typeof config.command === "string" ? config.command.trim() : "";
    if (configuredCommand && configuredCommand !== "dsh") {
        return { command: configuredCommand, prefixArgs: [] };
    }

    const configuredDirectory = typeof config.dshDir === "string" && config.dshDir.trim()
        ? config.dshDir.trim() : process.env.DSH_DIR?.trim();
    const candidates = configuredDirectory ? [resolve(configuredDirectory)] : [
        // The same relative layout holds for backend/src and backend/dist.
        fileURLToPath(new URL("../../../../../deepseek-harness/", import.meta.url)),
        ...[process.cwd(), dirname(process.cwd()), dirname(dirname(process.cwd()))]
            .map(directory => join(directory, "deepseek-harness")),
    ];
    for (const directory of candidates) {
        const entry = join(directory, "apps", "cli", "src", "bin.ts");
        if (!existsSync(entry)) continue;
        let loader: string;
        try {
            loader = createRequire(join(directory, "package.json")).resolve("tsx/esm");
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            throw new Error(`DSH checkout found at ${directory}, but tsx/esm is unavailable. Install the checkout dependencies before running the agent.`, { cause: error });
        }
        return {
            command: process.execPath,
            prefixArgs: ["--import", pathToFileURL(loader).href, entry],
            sourceDirectory: directory,
        };
    }
    if (configuredDirectory) {
        throw new Error(`DSH_DIR/dshDir must point to a checkout containing apps/cli/src/bin.ts: ${configuredDirectory}`);
    }
    return { command: "dsh", prefixArgs: [] };
}
