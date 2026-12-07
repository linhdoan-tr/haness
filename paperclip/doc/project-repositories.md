# Direct GitHub repositories

The new-project dialog collects project details only. Repositories are configured
inside a project: Add repository opens a separate dialog from Overview or
Configuration. That dialog accepts a GitHub HTTPS URL, an optional access token
for a private repository, and a base branch. Connecting a GitHub account in Apps
is not required. Existing connection-catalog and URL-only API inputs remain supported.

`POST /api/companies/:companyId/project-repository-preview` is a board-only,
company-authorized read. Its body is `{ url, accessToken?, baseBranch? }`. It
returns normalized repository identity, visibility, the default branch, and up to
100 branch suggestions. Users can enter a branch name that does not exist yet.
An empty repository returns an empty suggestion list. If branch discovery fails,
the response includes `branchDiscoveryWarning` and still permits manual entry.
Responses are not
cached. Tokens are sent in an authorization header only to `api.github.com`;
redirects are rejected.

`POST /api/projects/:id/repositories` attaches one source to an existing project.
It requires board access plus project read/workspace-write permission. The body
is `{ url, accessToken?, baseBranch? }`. Repository discovery runs before the
transaction; the transaction locks the project, verifies its company and active
state, rejects duplicate URLs and appends a workspace without replacing existing
sources. Creation of the workspace, encrypted credential and activity entry is
atomic. It returns the updated project with status 201.

`POST /api/companies/:companyId/projects` accepts optional `repositorySources`,
an array of the same input objects (up to 20). Creation rechecks repository access
without requiring the selected branch to exist, then saves that branch in both `repoRef` and
`defaultRef` on the project workspace. Omitting the branch uses the repository's
current default. Direct sources cannot be combined with an inline `workspace`.

For a private source, the token is saved through the existing encrypted secret
service. Workspace metadata contains only the secret ID. The secret's binding
records its company, project, workspace and normalized repository URL; Git
credential resolution verifies all four before resolving the secret. Existing
host-operation checks and foreground task workspace authorization still run
before a token is delivered. Public repositories do not retain a supplied token.
Raw tokens are absent from project responses and project activity details.

The GitHub endpoints and required token permissions are documented in
[Get a repository](https://docs.github.com/en/rest/repos/repos#get-a-repository)
and [List branches](https://docs.github.com/en/rest/branches/branches#list-branches).
For a fine-grained token, branch discovery requires repository Contents read
permission; Git push also requires Contents write permission.
