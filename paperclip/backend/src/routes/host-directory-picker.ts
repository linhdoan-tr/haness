import {Router} from "express";
import {forbidden} from "../errors.js";
import {
    hostDirectoryPickerAvailable,
    pickHostDirectory,
} from "../services/host-directory-picker.js";

/**
 * Host-local folder picker. Lets a signed-in board user on a local deployment
 * open the native OS "choose folder" dialog and get back an absolute host path,
 * instead of copy-pasting one by hand. Not company-scoped: it reads nothing but
 * the host's own filesystem chooser and returns only the path the user selects.
 */
export function hostDirectoryPickerRoutes() {
    const router = Router();

    // Lets the UI decide whether to offer a native "Browse…" button or fall back
    // to the paste-a-path instructions.
    router.get("/host/directory-picker", (_req, res) => {
        res.json({available: hostDirectoryPickerAvailable()});
    });

    router.post("/host/directory-picker", async (req, res) => {
        if (req.actor.type !== "board") {
            throw forbidden("A signed-in board user is required to open the folder picker");
        }
        const initialPath = typeof req.body?.initialPath === "string" ? req.body.initialPath : undefined;
        const result = await pickHostDirectory(initialPath);
        if (result.status === "unavailable") {
            res.status(409).json({available: false, reason: result.reason});
            return;
        }
        if (result.status === "canceled") {
            res.json({canceled: true});
            return;
        }
        res.json({path: result.path});
    });

    return router;
}
