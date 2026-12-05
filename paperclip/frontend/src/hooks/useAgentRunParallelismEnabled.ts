import {useContext} from "react";
import {QueryClient, QueryClientContext, useQuery} from "@tanstack/react-query";
import type {InstanceExperimentalSettings} from "@paperclipai/shared";
import {instanceSettingsApi} from "@/api/instanceSettings";
import {queryKeys} from "@/lib/queryKeys";

export function resolveAgentRunParallelismEnabled(
    settings:
        | Pick<InstanceExperimentalSettings, "enableAgentRunParallelism">
        | null
        | undefined,
): boolean {
    return settings?.enableAgentRunParallelism === true;
}

let detachedClient: QueryClient | null = null;

function getDetachedClient(): QueryClient {
    detachedClient ??= new QueryClient();
    return detachedClient;
}

/**
 * Whether one agent may run several task sessions in parallel. This gates a new
 * behavior, so it fails closed: missing values, loading states, and read
 * failures all resolve to disabled until an instance explicitly opts in.
 */
export function useAgentRunParallelismEnabled(): { enabled: boolean; loaded: boolean } {
    const contextClient = useContext(QueryClientContext);
    const query = useQuery(
        {
            queryKey: queryKeys.instance.experimentalSettings,
            queryFn: () => instanceSettingsApi.getExperimental(),
            enabled: contextClient != null,
        },
        contextClient ?? getDetachedClient(),
    );

    if (!contextClient) return {enabled: false, loaded: true};

    return {
        enabled: resolveAgentRunParallelismEnabled(query.data),
        loaded: query.isFetched,
    };
}
