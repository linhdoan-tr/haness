# Knowledge Hub

The company Knowledge page (`/<companyPrefix>/knowledge`) implements the five
navigation groups from `doc/me/knowledgehub/knowledge-hub-v2.html` inside the
existing Paperclip shell. The `view` query parameter selects a subpage; `tag` and
`source` retain library filters in links. Unknown views fall back to Documents.

## Current capabilities

- Document CRUD, text-file import (Markdown, TXT, CSV, JSON, HTML, XML, up to 2 MB),
  content download, inventory/report export, filtering and 25-row pagination.
- Spaces are views grouped by document tags; sources are views grouped by source
  labels. They are not independent containers or synchronization connectors.
- Knowledge Explorer and Retrieval Playground call the existing company-scoped
  RAG search API. Playground exposes Top K (1–20), client-side minimum score,
  request preview, returned similarity scores and elapsed request time.
- Overview, health and analytics derive measurements from current document state.
  Index failures and active work take precedence over a stale revision marker.
- Pipeline exposes document ingest states and reindex requests. Refresh reads
  persisted state; no idle polling or simulated job percentages are added.
- Knowledge writes enforce the existing company and actor guards and record
  `knowledge.created`, `knowledge.updated`, `knowledge.deleted` and
  `knowledge.reindex_requested` activity events against `knowledge_document`.
  The audit page shows the latest 100 such events. Existing documents' historical
  actions are not backfilled, and document bodies are not copied into audit events.
- Switching companies unmounts all editor and retrieval state. Query cache keys
  include company identity.

## Infrastructure and capability boundaries

Documents use the existing knowledge tables. No schema migration is required.
Ingestion and semantic search require the standalone RAG service, configured on
Paperclip with `RAG_SERVICE_URL` (existing default: `http://127.0.0.1:8900`). A
missing service leaves document storage available, records ingest failures and
surfaces retrieval errors in the UI. Configure embeddings/vector storage in the
RAG service deployment; this UI does not overwrite deployment configuration.

The HTML reference includes simulated workflows beyond the current API. Review &
Approval explicitly describes the absence of lifecycle approval gates; Access
Control describes company isolation and links to company membership settings.
Per-document ACLs, confidentiality, draft/publish/archive lifecycle, document
version history, automatic source synchronization, PDF/Office extraction,
historical search analytics and golden-dataset evaluations require additional
backend contracts. Their tabs display capability boundaries rather than
simulated operational results. Integrations documents the authenticated API and
links to Apps. Infrastructure Settings is informational.

## Focused verification

Run the frontend model tests with the frontend Vitest configuration and the
knowledge route suite with a Node Vitest configuration. The route suite mocks
service persistence and authorization helpers to verify route wiring, rejection,
query validation and audit calls; it does not establish live database or RAG
acceptance. Exercise document CRUD and retrieval against the local stack for
runtime acceptance. Successful semantic retrieval requires a running RAG service.
