import type { boardApiKeys } from "@paperclipai/db";
import type { AuthorizationActor } from "../services/authorization.js";

/** The authentication middleware initializes this even for unauthenticated requests.
 * Keep the HTTP identity metadata alongside the normalized authorization actor. */
declare global {
  namespace Express {
    interface Request {
      actor: AuthorizationActor & {
        userId?: string;
        agentId?: string;
        companyId?: string;
        runId?: string;
        keyId?: string;
        userName?: string | null;
        userEmail?: string | null;
        identityContextId?: string | null;
        canManageExperimentalSettings?: boolean;
        keyCompanyId?: string | null;
        keyLockedProfile?: string | null;
        keyScopes?: (typeof boardApiKeys.$inferSelect)["scopes"];
      };
    }
  }
}
export {};
