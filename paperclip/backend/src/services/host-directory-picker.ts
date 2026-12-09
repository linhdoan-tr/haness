import {execFile} from "node:child_process";
import process from "node:process";

/**
 * Opens a native OS "choose folder" dialog on the host the server runs on and
 * returns the absolute path the user picked.
 *
 * This only makes sense on a local, single-user deployment where the server and
 * the browser share a machine and a desktop session — exactly the case where the
 * project codebase local-folder control is shown (host paths are meaningful). On
 * a headless or remote host there is no display to draw a dialog on, so
 * {@link hostDirectoryPickerAvailable} reports `false` and callers fall back to
 * pasting a path by hand. Nothing here hardcodes a deployment policy; it reflects
 * what the host can actually do.
 */

export type HostDirectoryPickResult =
    | {status: "picked"; path: string}
    | {status: "canceled"}
    | {status: "unavailable"; reason: string};

// Give the user time to browse, but do not pin a request open forever.
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

function hasDisplaySession(): boolean {
    if (process.platform === "win32" || process.platform === "darwin") return true;
    // Linux/other X11 or Wayland: a dialog needs a display server.
    return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

/**
 * Whether a native folder dialog can be shown on this host. Explicitly disabled
 * by setting `PAPERCLIP_DISABLE_NATIVE_DIALOGS=1` (useful for headless hosts that
 * still set DISPLAY, or to force the paste-a-path fallback in the UI).
 */
export function hostDirectoryPickerAvailable(): boolean {
    if (process.env.PAPERCLIP_DISABLE_NATIVE_DIALOGS === "1") return false;
    return hasDisplaySession();
}

function runPicker(
    command: string,
    args: string[],
    env: NodeJS.ProcessEnv,
): Promise<HostDirectoryPickResult> {
    return new Promise((resolve) => {
        execFile(
            command,
            args,
            {timeout: DIALOG_TIMEOUT_MS, windowsHide: true, env, maxBuffer: 1024 * 64},
            (error, stdout, stderr) => {
                const out = (stdout ?? "").trim();
                if (!error) {
                    if (out.length > 0) {
                        resolve({status: "picked", path: out});
                    } else {
                        // Empty success output is treated as a cancellation.
                        resolve({status: "canceled"});
                    }
                    return;
                }
                // execFile sets `code` to the exit code (number) on a nonzero exit,
                // or to a string like "ENOENT" when the launcher cannot be spawned.
                const err = error as Error & {code?: number | string; killed?: boolean};
                // Launcher missing on PATH.
                if (err.code === "ENOENT") {
                    resolve({status: "unavailable", reason: `${command} is not available on this host`});
                    return;
                }
                // Our scripts exit with code 2 on an explicit cancel; osascript/zenity
                // exit 1 on cancel. Treat any of these, or a surviving stdout path, as
                // a user action rather than a failure.
                if (out.length > 0) {
                    resolve({status: "picked", path: out});
                    return;
                }
                const canceledText = /user canceled|user cancelled/i.test(stderr ?? "");
                if (err.code === 2 || err.code === 1 || canceledText) {
                    resolve({status: "canceled"});
                    return;
                }
                resolve({
                    status: "unavailable",
                    reason: (stderr ?? "").trim() || err.message || "Native folder dialog failed",
                });
            },
        );
    });
}

const WINDOWS_SCRIPT = [
    "Add-Type -AssemblyName System.Windows.Forms | Out-Null;",
    "$owner = New-Object System.Windows.Forms.Form;",
    "$owner.TopMost = $true;",
    "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog;",
    "$dialog.Description = 'Select the project folder';",
    "$dialog.ShowNewFolderButton = $true;",
    "if ($env:PAPERCLIP_PICK_INITIAL) { try { $dialog.SelectedPath = $env:PAPERCLIP_PICK_INITIAL } catch {} }",
    "$result = $dialog.ShowDialog($owner);",
    "$owner.Dispose();",
    "if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) } else { exit 2 }",
].join(" ");

/**
 * Show the native folder dialog and resolve with what the user did. Never
 * rejects: a missing display/launcher resolves to `unavailable`, a dismissed
 * dialog to `canceled`.
 */
export async function pickHostDirectory(initialPath?: string | null): Promise<HostDirectoryPickResult> {
    if (!hostDirectoryPickerAvailable()) {
        return {status: "unavailable", reason: "No desktop session is available on this host"};
    }

    const initial = typeof initialPath === "string" && initialPath.trim().length > 0
        ? initialPath.trim()
        : undefined;

    if (process.platform === "win32") {
        const env = {...process.env};
        if (initial) env.PAPERCLIP_PICK_INITIAL = initial;
        else delete env.PAPERCLIP_PICK_INITIAL;
        return runPicker(
            "powershell.exe",
            ["-NoProfile", "-STA", "-Command", WINDOWS_SCRIPT],
            env,
        );
    }

    if (process.platform === "darwin") {
        // choose folder returns the folder; POSIX path yields an absolute path.
        // Cancel raises error -128 (exit 1), handled above.
        return runPicker(
            "osascript",
            ["-e", 'POSIX path of (choose folder with prompt "Select the project folder")'],
            process.env,
        );
    }

    // Linux and other X11/Wayland desktops: prefer zenity, fall back to kdialog.
    const zenity = await runPicker(
        "zenity",
        ["--file-selection", "--directory", "--title=Select the project folder"],
        process.env,
    );
    if (zenity.status !== "unavailable") return zenity;

    return runPicker(
        "kdialog",
        ["--getexistingdirectory", initial ?? process.env.HOME ?? "."],
        process.env,
    );
}
