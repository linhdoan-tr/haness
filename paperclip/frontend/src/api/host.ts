import {api} from "./client";

export type HostDirectoryPickResponse =
    | {path: string; canceled?: undefined}
    | {canceled: true; path?: undefined};

export const hostApi = {
    /** Whether the host can show a native folder dialog (local desktop deployments). */
    directoryPickerAvailable: () =>
        api.get<{available: boolean}>("/host/directory-picker"),
    /** Open the native folder dialog on the host and resolve with the chosen absolute path. */
    pickDirectory: (initialPath?: string) =>
        api.post<HostDirectoryPickResponse>("/host/directory-picker", {initialPath}),
};
