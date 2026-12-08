import { parse, stringify } from "yaml";

function object(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Project role commands and declared resources from the actual BMAD YAML. */
export function parseBmadCapabilities(persona: string, files: string[]) {
    const block = /```ya?ml\s*\n([\s\S]*?)```/i.exec(persona)?.[1];
    if (!block) throw new Error("The BMAD role has no YAML definition.");
    const definition = object(parse(block));
    const commands = (Array.isArray(definition.commands) ? definition.commands : [definition.commands])
        .flatMap(value => Object.entries(object(value)))
        .map(([name, value]) => ({ name: `*${name}`, description: typeof value === "string" ? value : stringify(value).trim() }));
    const resources = Object.entries(object(definition.dependencies)).flatMap(([category, names]) =>
        (Array.isArray(names) ? names : []).filter((name): name is string => typeof name === "string").map(name => {
            const path = `.bmad-core/${category}/${name}`;
            return { category, name, path, available: files.includes(path) };
        }),
    );
    return { commands, resources };
}
