# StateSync Studio — Milestones 1–4 in progress

StateSync Studio is implemented incrementally from PRD SNH-WD-01. Milestones 1–2 provide the deterministic inspection-report engine and Fastify/ws/PostgreSQL server. Milestone 3 adds the local-first browser client. Milestone 4 is in progress: the vertical slice includes the inspection workspace, two seeded reports, resume context panel, sync inspector, conflict preview, accessibility controls, explicit restore events, and seeded transport-fault controls. The complete two-device journey and container smoke remain open.

## Unified architecture

```text
Browser A (Dexie + Zustand + Service Worker) ─┐
                                               │ same-origin HTTP / WebSocket :3000
Browser B (Dexie + Zustand + Service Worker) ─┘
                              │
                              ▼
                 ┌──────────────────────────────┐
                 │ Fastify + ws + Next.js       │
                 │ /health /ready               │
                 │ /api/* and /ws               │
                 │ Next request-handler fallback│
                 └──────────────┬───────────────┘
                                │
                                ▼
                    PostgreSQL 16 event log
                    users · devices · documents
                    events · versions · conflicts
                    workspace_state
```

Fastify owns the authenticated API, WebSocket upgrades, health probes, and event ingestion. The same process delegates page, asset, and app-shell requests to the prepared Next.js handler. Docker exposes only port 3000; Compose starts PostgreSQL first, then applies the migration, seeds the demo data, and starts this combined process.

## Architecture decisions

StateSync uses a custom fixed-width Hybrid Logical Clock plus device-ID tie-breaker and a `seen` vector on every event. The event log is preferred over a CRDT dependency because the PRD requires explicit delete-wins tombstones, deterministic conflict records, auditable server ordering, signed role enforcement, and an explicit restore event. The reducer remains pure and is shared by server, local client, restore, and chaos verification paths. IndexedDB stores local events immediately; server acknowledgement is separate from local commit.

## Disclosures

Third-party runtime/dev packages used include Next.js, React, Fastify, `ws`, `pg`, Dexie, Zustand, Tailwind CSS, Vitest, and Playwright. AI tools used during the 1–6 December 2026 build window were Manus and Google Gemini.

## Engine and server

- `engine/`: fixed-width string HLC and seen-vector event schema, CaptureLayer, deterministic inspection-report reducer, conflict rules, accessibility-aware restore, and SyncEngine.
- `server/`: Fastify HTTP fallback, ws transport, signed sessions, PostgreSQL EventStore, migrations, and seed.
- `migrations/001_initial.sql` and `002_event_sequence_per_document.sql`: PRD tables and per-document device sequence uniqueness.

The client imports `CaptureLayer`, `SyncEngine`, `reduceEvents`, and `restore` from `engine/`. It does not duplicate HLC, reducer, or conflict logic.

## Milestone 3 client

- `client/db.ts`: Dexie stores for `events`, `snapshots`, `workspace_state`, and `meta`. Events are written immediately as unacknowledged and retained as the replay log; snapshots do not compact history until restore supports snapshot baselines.
- `client/transportAdapter.ts`: the single HTTP/WebSocket boundary for login, catch-up, event ingestion, version saving, simulated offline mode, browser online detection, paused frames, and exponential backoff.
- `client/store.ts`: Zustand sync loop wiring local capture, restore, catch-up, pending-drain, workspace persistence, conflicts, status, and snapshot cleanup.
- `public/sw.js`: app-shell/static cache with `/api/*` and `/ws` explicitly left on the network.
- `app/page.tsx`: responsive sign-in, report selection, inspection workflow, resume, accessibility, conflict, sync, and chaos workspace for the seeded accounts.

## Verification

```sh
npm install
npm run typecheck
npm test
npm run test:e2e
npm run build
```

Current evidence: 34 Vitest tests pass across engine, server, client, and seeded chaos suites; TypeScript checking, the Next.js production build, and seven Playwright tests pass, including the full two-device journey and session restoration after reload. Browser evidence covers offline edits, pending queue growth, causal batch replay, cross-device context restore, focus/accessibility restoration, concurrent checklist-note conflict metadata, reconnect convergence, viewer rejection over HTTP and WebSocket, cleared-browser server recovery, idempotent retry, keyboard-visible shell navigation, stable local device identity across reload, and phone-width rendering. The combined production entry point was directly verified with HTTP 200 `/`, `/health`, and `/ready` responses. Docker container smoke execution was not run in this audit.

## Two-minute judge test

1. Run `docker compose up --build`, then open `http://localhost:3000`. The sandbox used for this handoff does not provide Docker; use `npm run test:e2e` for the same-origin in-memory acceptance server.
2. In Laptop A, sign in as `editor / editor-demo`, choose Pump Station 7, open Checklist, select the pump-leak item, set Large text, High contrast, and Reduced motion, then enable Offline mode.
3. Edit the checklist note and confirm the Sync Inspector queue increases. In Tablet B, sign in with the same editor account, choose Pump Station 7, and select the Laptop A resume context. Confirm the Checklist stage, selected item, focus target, accessibility settings, restore announcement, and pending-source warning.
4. Edit the same note on Tablet B, reconnect Laptop A, and inspect both conflict cards. They show both values, device IDs, fixed HLC timestamps, and an explicit restore action. The queues drain to zero after acknowledgement.
5. Sign in as `viewer / viewer-demo` or send a write request with its signed token. The UI is read-only and the server returns `403 viewer_cannot_write`.

## Honest limits

The browser acceptance fixture uses an in-memory EventStore because this sandbox has no Docker daemon or PostgreSQL service; production Compose uses PostgreSQL and the same EventStore contract. Resume source cards identify known contexts and clearly warn that unsynced changes stay on the source device; the server does not claim knowledge of an offline queue it has never received. The implementation is a field-inspection reporting vertical slice, not a file/evidence-upload system, team-management product, or general-purpose CRDT editor.

## Run the client

```sh
npm run dev
```

The Next.js client and Fastify/WebSocket server run together through the same-origin combined entry point. The container applies the database migration and seeds missing demo data before starting the server; Docker Compose also starts PostgreSQL and waits for it to become healthy.

## Deployment smoke test

The Fastify service listens on `PORT` (default `3000`) and exposes unauthenticated `GET /health` and `GET /ready` probes. The container includes a Docker healthcheck against `/health`. Production startup requires a unique random `SESSION_SECRET` of at least 32 characters; Compose refuses to start without it. The PostgreSQL service must become healthy before migrations, seed data, and the server start.

```sh
# Set SESSION_SECRET in your shell to a unique random value of at least 32 characters first.
docker compose up --build
curl http://localhost:3000/health
curl http://localhost:3000/ready
```

The two-minute demo flow is: sign in as `editor/editor-demo`, choose either the Pump Station 7 or Water Treatment Unit report, move to Checklist, select or edit a check, switch on the offline toggle, make another local edit, then reconnect and inspect the queue/conflict state. Use `viewer/viewer-demo` to verify read-only behavior. `Reset local demo` clears only the current browser's IndexedDB state.
