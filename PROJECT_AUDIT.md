# InnovationOS — Project Audit

| | |
|---|---|
| **Scope** | Read-only audit of the `innovation-os` monorepo. No source or configuration files were changed. This document is the only file created. |
| **Audit date** | 2 December 2026 |
| **Method** | Every source file under `packages/*/src`, all configs, hooks, steering files, Prisma schema, tests and the saved `.turbo` build logs were read. Tests and builds were **not executed**, because running them rewrites `prisma/test.db`, `dist/` and `*.tsbuildinfo`. |
| **Evidence labels** | **[Verified]** read directly in code or config. **[Inferred]** deduced from code or config but not observed at runtime. **[Unverified]** a hypothesis that needs logs or a run to confirm. |
| **Secrets** | No secret values appear in this document. See §18 for a credential exposure that needs action. |

---

## Table of contents

1. Executive summary
2. Repository root and Git state
3. Complete repository structure
4. Architecture and module descriptions
5. Frontend
6. Backend: API, services, middleware
7. AI agents and workflows
8. Shared package
9. Database
10. Authentication and authorization
11. Environment variables
12. Third-party integrations
13. Build configuration, dependency graph, build order
14. Steering document implementation matrix
15. Test coverage
16. Implementation status by module
17. Bugs, incomplete features, technical debt
18. Security and privacy assessment
19. Vercel deployment failure investigation
20. Required deployment architecture
21. Deployment blockers
22. Prioritized recommendations
23. Audit limitations and verification

---

## 1. Executive summary

InnovationOS is a student-oriented "AI startup accelerator". A user submits one idea form. Four sequential LLM agents (validation, competitor analysis, roadmap, feasibility) run, then a report generator writes an executive summary. The UI shows live progress over Server-Sent Events (SSE).

**State of the project.** The core pipeline, data model, agents and a well-tested backend exist. The frontend has three pages. The product is feature-complete for its MVP scope but **not deployable as-is**.

**Top findings (details in later sections):**

1. **The project has no Git repository of its own.** `git rev-parse --show-toplevel` from inside `innovation-os` returns `C:/Users/Zone Tech`, your home directory. That repo has a `master` branch with zero commits and a remote named `origin` pointing at an unrelated GitHub repository (`API-integration`). Vercel and every CI system need a repo rooted at `innovation-os`. (§2)
2. **Live-looking API keys are stored in `packages/backend/.env`**, including one in a commented-out line. They were displayed in this audit session's tool output. Treat them as exposed and rotate them. (§18)
3. **The Vercel failures have identifiable causes in the config.** TS6305 comes from a missing `@innovationos/shared` dependency in the backend `package.json`, which stops Turbo from building `shared` first. TS7006 is most likely caused by `prisma generate` never running in a clean build. (§19)
4. **This monorepo needs two hosts, not one.** The Next.js frontend fits Vercel. The Express backend needs a persistent Node host and a PostgreSQL database, because it uses SSE, in-process background work, in-memory subscriber state and SQLite. (§20)
5. **The agent pipeline is started by hook files**, and the default hook directory is computed from `process.cwd()` in a way that points outside the repository when the server runs from `packages/backend`. If hooks do not load, no agent ever runs. (§17, B-01)
6. **The frontend production build has failed at least once.** The saved log shows `next build` aborting on an ESLint rule definition error, and no `BUILD_ID` exists in `.next`. (§19.5)

---

## 2. Repository root and Git state

| Item | Finding | Evidence |
|---|---|---|
| Project root | `C:\Users\Zone Tech\Desktop\innovation-os` | [Verified] |
| `.git` inside project root | **Not present** | [Verified] directory listing |
| Git top-level seen from project root | `C:/Users/Zone Tech` (the user's home directory) | [Verified] `git rev-parse --show-toplevel` |
| Branch / commits | `master`, **no commits yet** | [Verified] |
| Remote | `origin` → a GitHub repo named `API-integration` (not InnovationOS) | [Verified] |
| Working tree | The whole home directory shows as untracked, including `.ssh`, `.aws`, `AppData`, `Documents` | [Verified] `git status` output |

**Consequences**

- Running `git add .`, `git add -A` or an IDE "stage all" from a folder under the home directory would stage personal files, including `.ssh` and `.aws`.
- Vercel, Render, Railway and GitHub Actions cannot deploy this project from that repo layout.
- `.gitignore` inside `innovation-os` does apply to files below it, so `packages/backend/.env` and `*.db` are ignored by name. That does not protect you if a repo is ever created at the wrong level.

**Note on process:** during this audit, read-only Git commands (`status`, `log`, `remote`, `rev-parse`) were run with the project folder as working directory. Git resolved them to the home-directory repo. Nothing was staged, committed or changed. No further Git commands were run after that was identified.

---

## 3. Complete repository structure

`node_modules/` (about 1,000 packages, hoisted at the root), `.turbo/`, `dist/`, `.next/` and `*.tsbuildinfo` are build or install artifacts and are summarized, not expanded.

```
innovation-os/
├── .env.example                  template (incomplete, see §11)
├── .eslintrc.js                  root ESLint, root:true, no React plugins
├── .gitignore
├── .prettierrc
├── package.json                  npm workspaces: packages/*; turbo 1.13.4, TS 5.4.5
├── package-lock.json
├── tsconfig.json                 base config: composite, commonjs, ES2022, strict
├── turbo.json                    "pipeline" syntax (Turbo 1.x)
├── PROJECT_AUDIT.md              this file
├── .kiro/
│   ├── hooks/                    7 JSON hook configs (event → action pipeline)
│   │   ├── on-idea-submitted.json         enabled   idea.submitted → validation
│   │   ├── on-validation-completed.json   enabled   → competitor
│   │   ├── on-competitor-completed.json   enabled   → roadmap
│   │   ├── on-roadmap-completed.json      enabled   → feasibility
│   │   ├── on-feasibility-completed.json  enabled   → generate_report
│   │   ├── on-funding-completed.json      DISABLED  (post-MVP)
│   │   └── on-pitch-completed.json        DISABLED  (post-MVP)
│   └── steering/                 6 markdown policy files injected into every LLM call
│       ├── actionable-recommendations.md
│       ├── ethical-ai.md
│       ├── explainability.md
│       ├── real-world-impact.md
│       ├── scoring-methodology.md
│       └── student-first.md
├── .turbo/                       Turbo daemon logs and cookies (artifact)
└── packages/
    ├── shared/                   @innovationos/shared (types + INDUSTRIES + isApiError)
    │   ├── package.json, tsconfig.json
    │   ├── src/index.ts
    │   ├── src/types/{agents,api,hooks,project,report}.ts
    │   └── dist/                 built output (gitignored)
    ├── backend/                  @innovationos/backend (Express 4 + Prisma 5 + SQLite)
    │   ├── .env                  local secrets (gitignored, see §18)
    │   ├── package.json, tsconfig.json
    │   ├── prisma/
    │   │   ├── schema.prisma
    │   │   ├── migrations/20260607155429_init/migration.sql + migration_lock.toml
    │   │   ├── dev.db, test.db   SQLite files (gitignored)
    │   └── src/
    │       ├── server.ts
    │       ├── agents/           BaseAgent, ValidationAgent, CompetitorAgent,
    │       │                     RoadmapAgent, FeasibilityEngine, parseJsonSafe
    │       ├── config/           featureFlags.ts, scoringWeights.ts
    │       ├── lib/              errors.ts, logger.ts, prisma.ts
    │       ├── middleware/       errorHandler.ts, requestLogger.ts, validateBody.ts
    │       ├── routes/           projects.ts, reports.ts, sse.ts, config.ts (empty)
    │       ├── services/         AgentOrchestrator, HooksEngine, LLMClient,
    │       │                     ReportGenerator, SSEBroadcaster, SteeringLoader
    │       └── **/__tests__/     15 test suites (see §15)
    └── frontend/                 @innovationos/frontend (Next.js 14.2.5, App Router)
        ├── package.json, tsconfig.json, next.config.mjs
        ├── postcss.config.js, tailwind.config.ts, next-env.d.ts
        └── src/
            ├── app/              layout.tsx, page.tsx, globals.css,
            │                     projects/page.tsx, projects/[id]/page.tsx,
            │                     projects/[id]/report/page.tsx
            ├── components/ui/    AgentStatusBadge, Badge, ScoreCard
            ├── hooks/useSSE.ts
            ├── lib/              api.ts, utils.ts
            └── store/projectStore.ts   (Zustand)
```

Missing items worth noting: no `README.md`, no `vercel.json`, no CI workflow, no `Dockerfile`, no `.env.example` for the frontend, no `.eslintrc` inside `packages/frontend`, no frontend or shared tests, no health-check endpoint.

---

## 4. Architecture and module descriptions

```
 Browser ──HTTP/SSE──► Next.js frontend (:3000)
                          │  next.config rewrites /api/* → http://localhost:3001  (hard-coded)
                          ▼
                    Express backend (:3001)
     ┌────────────────────┼──────────────────────────────┐
  routes/*           HooksEngine ◄── .kiro/hooks/*.json    SSEBroadcaster (in-memory Map)
     │                    │ dispatch(event)                      ▲
     │                    ▼                                      │ broadcast
     │            AgentOrchestrator ──► Agents ──► LLMClient ────┤
     │                    │                │            │        │
     ▼                    ▼                ▼            ▼        │
  Prisma ◄────────── status/outputs   SteeringLoader   Gemini ──fallback──► OpenAI-compatible
 (SQLite file)                        (.kiro/steering)   (e.g. Groq)
```

**Module responsibilities**

| Module | Responsibility |
|---|---|
| `routes/projects.ts` | Create/list/get projects, read agent runs and outputs, retry an agent. |
| `routes/reports.ts` | Fetch the assembled report, trigger regeneration. |
| `routes/sse.ts` | Open an SSE stream per project. |
| `HooksEngine` | Loads hook JSON, matches events and conditions (event name, `agentType`, feature flag), runs `trigger_agent` or `generate_report`. |
| `AgentOrchestrator` | Sets `AgentRun` status, broadcasts SSE, runs a 10-second countdown ticker, instantiates agents, dispatches `agent.completed`. |
| `BaseAgent` | Template method: load steering → build prompt → call LLM → parse → persist, with 3 parse attempts. |
| `LLMClient` | Gemini first, OpenAI-compatible fallback. JSON-only system instruction. |
| `SteeringLoader` | Reads all `.kiro/steering/*.md` and prepends them as the system context. |
| `ReportGenerator` | Verifies four agents completed, gathers outputs, asks the LLM for a ≤300-word summary, upserts the report. |
| `SSEBroadcaster` | In-process `Map<projectId, Set<Response>>`. Single instance only. |
| `featureFlags` | Reads five booleans from the environment at module load. |

---

## 5. Frontend

**Stack [Verified]:** Next.js 14.2.5 (App Router), React 18.3.1, TypeScript 5.4.5, Tailwind 3.4.6 (dark theme, CSS variables), Zustand 4.5.4, react-hook-form 7.52.1 with `@hookform/resolvers` + zod 3.23.8, lucide-react, clsx, tailwind-merge, class-variance-authority.

**Unused dependencies [Inferred, no import found in files read]:** `swr`, `lucide-react`, `class-variance-authority`, `playwright`, `jest-axe`, `@testing-library/*`.

**Routes**

| Route | Type | Purpose |
|---|---|---|
| `/` | Client component | Idea form (6 fields, zod validation mirroring backend limits, live character counters). On success it calls `POST /api/projects` and redirects to `/projects/:id`. |
| `/projects` | **Server component** | Lists projects. Calls `fetch('http://localhost:3001/api/projects', {cache:'no-store'})` directly, and returns `[]` on any error, so a failure looks like "No projects yet". |
| `/projects/[id]` | Client component | Dashboard: pipeline stepper, four collapsible agent sections, retry buttons, report teaser. Combines SSE, 3-second polling and a store. |
| `/projects/[id]/report` | Client component | Full report page with a 5-second poll until the report exists, plus an AI disclaimer footer. |

**State and data flow:** `useProjectStore` (Zustand) holds live agent statuses, `timeRemaining` and `reportReady`. `useSSE` opens an `EventSource('/api/sse/:id')` and handles `agent_status`, `time_remaining` and `report_ready`. `api.ts` is a thin `fetch` wrapper against the relative base `/api`.

**Components:** `Badge`, `AgentStatusBadge`, `ScoreCard` (adds a generic note when score < 40). All other UI is inline in page files (about 880 lines in the dashboard page).

**Frontend defects and risks [Verified in code, not executed]**

- `next.config.mjs` rewrite destination is hard-coded to `http://localhost:3001`.
- `projects/page.tsx` also hard-codes `http://localhost:3001` and hides errors.
- **Pending-report handling bug (F-01):** the backend answers `202 {"data":null,"status":"pending"}` while a report is not ready. `api.request()` returns `json.data ?? json`, and because `data` is `null` it returns the **whole object**, which is truthy. The dashboard and report page then treat it as a real report: `setPending(false)`, polling stops, and the page renders an empty summary and "Invalid Date".
- Navigation uses `<a href>` instead of `next/link`, so each navigation is a full page load.
- No error boundary, no `loading.tsx`, no `not-found.tsx`, no metadata beyond the root layout.
- The report page shows an AI disclaimer. The dashboard and per-agent views do not.
- `dataSourceAttribution` is never displayed anywhere in the UI.

---

## 6. Backend: API, services, middleware

**Stack [Verified]:** Express 4.19.2, Prisma 5.16.1 (SQLite), zod 3.23.8, pino 9.3.1 + pino-pretty, `@google/generative-ai` 0.24.1, `openai` 4.52.7, `@react-pdf/renderer` 3.4.4 (no usage found), jest 29.7 + ts-jest + fast-check 3.19.

**Middleware order in `server.ts`:** `express.json()` → `requestLogger` → `cors({origin: FRONTEND_URL || '*'})` → routers → `errorHandler`. The server only calls `listen` when `require.main === module`, and exports `app`.

### 6.1 REST API

| Method and path | Success | Errors | Notes |
|---|---|---|---|
| `POST /api/projects` | `201 {data: project+agentRuns}` | `400` with field errors | Zod: title 5–120, description 50–2000, problemStatement 20–1000, targetAudience 10–500, industry ∈ `INDUSTRIES`, goals 20–1000. Creates 4 `AgentRun` rows (`pending`), fires `idea.submitted` in the background. |
| `GET /api/projects` | `200 {data: [...]}` | — | Returns **every** project. Adds `agentStatuses`. No pagination. |
| `GET /api/projects/:id` | `200` | `404` | Includes `agentStatuses`. |
| `GET /api/projects/:id/agents` | `200 {data: AgentRun[]}` | `404` | |
| `GET /api/projects/:id/agents/:agentType` | `200 {data:{...run, output}}`; **`202`** while `pending`/`running` | `404` | Output shape depends on agent. Competitor SWOT and lists are JSON-parsed. |
| `POST /api/projects/:id/agents/:agentType/retry` | `202 {data:{accepted:true}}` | `404`, `409` if `running` | Resets the run to `pending` and re-runs in the background. |
| `GET /api/reports/:projectId` | `200` assembled report | **`202 {data:null,status:'pending'}`** if no report | Joins all four outputs and parses JSON string columns. |
| `POST /api/reports/:projectId/regenerate` | `202` | `404` | Errors from `generate()` are swallowed (`.catch(() => {})`). |
| `GET /api/sse/:projectId` | `text/event-stream` | — | Events: `heartbeat` (once, on connect), `agent_status`, `time_remaining`, `report_ready`. The `heartbeat()` helper exists but is never scheduled. |
| `/api/config` | — | — | Router is empty. |

Error envelope: `{ "error": { "message": "...", "fields"?: {...} } }`. Success envelope: `{ "data": ... }`. There is no `/health` or `/ready` endpoint.

### 6.2 Controllers

None. Route handlers contain the logic inline. Business logic lives in services and agents.

### 6.3 SSE events

| Event | Payload |
|---|---|
| `agent_status` | `{agentType, status, errorMessage?, timestamp}` |
| `time_remaining` | `{agentType, estimatedSeconds}`. A **fixed 60-second countdown**, not a real estimate. |
| `report_ready` | `{projectId, reportId, timestamp}` |
| `heartbeat` | `{timestamp}` sent once at connect |

---

## 7. AI agents and workflows

### 7.1 Agents

| Agent | `agentType` | Output (Zod-validated) | Persists to |
|---|---|---|---|
| `ValidationAgent` | `validation` | 4 scores (innovation, problem clarity, market demand, technical feasibility), 4 explanations (`min(50)` chars), ≥3 risks (High/Medium/Low), ≥3 recommendations with `impactRank`, `dataSourceAttribution` | `ValidationResult`, `ValidationRisk`, `ValidationRecommendation` (one `$transaction`) |
| `CompetitorAgent` | `competitor` | ≥3 competitors (Direct/Indirect/Substitute, optional `url`), SWOT (≥2 each), ≥2 market opportunities, ≥2 competitive advantages, attribution | `CompetitorAnalysis` (lists stored as JSON strings), `Competitor` |
| `RoadmapAgent` | `roadmap` | Exactly 6 phases in fixed order (Research, Validation, MVP, Testing, Launch, Growth), each ≥2 milestones, each with ≥1 deliverable, `endWeek > startWeek` | `RoadmapPhase`, `Milestone`, `Deliverable` (nested create in one `$transaction`) |
| `FeasibilityEngine` | `feasibility` | LLM returns 3 scores + 5 explanations (`min(40)` chars) + attribution. **Innovation score is read from `ValidationResult`**; **launch readiness is computed**, not LLM-generated | `FeasibilityScore` (attribution is parsed but **not stored**) |
| `ReportGenerator` (service, not an agent) | — | Executive summary (LLM text, trimmed to 300 words), `keyRecommendations` = titles of validation recommendations sorted by `impactRank` | `StartupIntelligenceReport` (upsert) |

Declared in `AgentType` but **not implemented**: `funding`, `mentor`, `pitch`. `instantiateAgent` throws `Unknown agent type` for them. Feature flags and disabled hooks are placeholders.

### 7.2 End-to-end workflow

```
POST /api/projects
  └─ create ProjectWorkspace + 4 AgentRun(pending) ─► 201 returned immediately
  └─ (background) hooksEngine.dispatch('idea.submitted')
        └─ hook on-idea-submitted → runAgent(validation)
             ├─ status running + SSE; 10 s ticker (fake 60 s countdown)
             ├─ BaseAgent.execute: load steering → prompt → LLM → parse (≤3 tries) → persist
             ├─ status completed + SSE
             └─ dispatch('agent.completed', {agentType:'validation'})
                  └─ on-validation-completed → runAgent(competitor)  … recursion …
                       └─ on-competitor-completed → runAgent(roadmap)
                            └─ on-roadmap-completed → runAgent(feasibility)
                                 └─ on-feasibility-completed → ReportGenerator.generate()
                                      └─ SSE report_ready
```

The whole chain is **one nested promise**: each `runAgent` awaits `dispatch`, which awaits the next `runAgent`. Agents never run in parallel. Failure of an agent is caught inside `runAgent`, recorded as `failed`, **not re-thrown**, so the chain stops quietly and downstream agents stay `pending`.

### 7.3 LLM retry and parsing

- Up to 3 attempts per agent for `AgentParseError` only, with 500 ms × attempt delay. Transport errors are not retried at the agent level.
- `parseJsonSafe` runs three passes: light fence-strip, full sanitization (BOM, fences, HTML entities, the `word>[` corruption pattern, replacement characters, trailing commas), then balanced-brace extraction.
- Gemini is called with `temperature: 0`. The OpenAI-compatible path sets no temperature and uses `response_format: json_object`.

### 7.4 Known workflow weaknesses (see §17)

Retry creates rows with `create`, not `upsert`, against `@unique` columns. A report-generation failure marks the **feasibility** agent as failed. A server restart leaves runs stuck in `running`, and retry then returns `409` forever.

---

## 8. Shared package

`@innovationos/shared`, `main: ./dist/index.js`, `types: ./dist/index.d.ts`, built with `tsc` (composite).

| Export | Kind |
|---|---|
| `AgentType`, `AgentStatus`, `RoadmapPhaseName`, `CompetitorCategory`, `Severity`, `Priority` | types |
| `AgentRunSummary`, `ValidationRisk`, `ValidationRecommendation`, `ValidationResultDto`, `Competitor`, `SwotAnalysis`, `CompetitorAnalysisDto`, `Deliverable`, `Milestone`, `RoadmapPhaseDto`, `FeasibilityScoreDto` | types |
| `Industry`, `CreateProjectDto`, `ProjectWorkspace`, `ProjectWorkspaceSummary`, `IdeaData` | types |
| `INDUSTRIES` (15 values) | **runtime value** |
| `StartupIntelligenceReportDto`, `FullReportData` | types |
| `ApiResponse`, `ApiErrorDetail`, `ApiErrorResponse`, `ApiResult` | types |
| `isApiError()` | **runtime function** |
| `HookActionType`, `HookTargetConditions`, `HookAction`, `HookConditions`, `HookConfig`, `HookEvent` | types |

Observations:

- Two different types are named `FullReportData`: the one exported here and a differently shaped one defined inside `ReportGenerator.ts`. Neither is used by the other.
- `HooksEngine.ts` re-declares its own hook interfaces instead of importing the shared ones.
- The frontend declares its own local DTO interfaces in `api.ts` and the page files instead of importing the shared DTOs.
- `shared` has no tests and no `test` script.

---

## 9. Database

**Engine [Verified]:** SQLite. `datasource db { provider = "sqlite" }` is hard-coded in `schema.prisma`. Prisma does not allow `env()` for `provider`, so the `DATABASE_PROVIDER` variable in `.env.example` has **no effect**. `migration_lock.toml` also locks the provider to `sqlite`. Only one migration exists (`20260607155429_init`) and it contains SQLite-specific SQL.

### 9.1 Models and relationships

```
ProjectWorkspace 1─* AgentRun                    @@unique(projectId, agentType)
ProjectWorkspace 1─1 ValidationResult 1─* ValidationRisk
                                      1─* ValidationRecommendation
ProjectWorkspace 1─1 CompetitorAnalysis 1─* Competitor
ProjectWorkspace 1─* RoadmapPhase 1─* Milestone 1─* Deliverable   @@unique(projectId, order)
ProjectWorkspace 1─1 FeasibilityScore
ProjectWorkspace 1─1 StartupIntelligenceReport
ProjectWorkspace 1─* ConversationHistory         (post-MVP stub, unused)
```

All children use `onDelete: Cascade`. IDs are `cuid()`.

| Model | Key columns | Notes |
|---|---|---|
| `ProjectWorkspace` | title, description, problemStatement, targetAudience, industry, goals, createdAt, updatedAt | No owner/user column. |
| `AgentRun` | agentType, status, errorMessage, startedAt, completedAt | `status` and `agentType` are free `String`, not enums. |
| `ValidationResult` | 4 int scores, 4 explanations, `dataSourceAttribution` | |
| `CompetitorAnalysis` | `swot*`, `marketOpportunities`, `competitiveAdvantages` | **Arrays stored as JSON strings.** |
| `FeasibilityScore` | 5 int scores, 5 explanations | **No `dataSourceAttribution` column.** |
| `StartupIntelligenceReport` | executiveSummary, `keyRecommendations` (JSON string), generatedAt, updatedAt | |

### 9.2 Constraints and index gaps

- Score ranges (0–100) are enforced only by Zod in agents, not by the database.
- No index on `ProjectWorkspace.createdAt`. `GET /projects` orders by it with no pagination.
- No foreign-key-to-enum constraint on `severity`, `priority`, `category`.

### 9.3 Production database configuration

- `DATABASE_URL=file:./dev.db` is a path relative to the Prisma schema directory. On a PaaS, the container file system is ephemeral, so data is lost on each deploy or restart. On Vercel serverless it is read-only except `/tmp`.
- The generated Prisma client in `node_modules/.prisma/client` contains only a **Windows** query engine (`query_engine-windows.dll.node`). The schema sets no `binaryTargets`, so a Linux build must run `prisma generate` on the target platform, or add the target explicitly.
- No `postinstall`, `prisma generate` or `prisma migrate deploy` step exists in any script.
- Moving to PostgreSQL requires changing the provider, regenerating migrations from scratch, and revisiting the string-typed JSON columns (these still work, but `Json` would be cleaner).

---

## 10. Authentication and authorization

**Status: not implemented [Verified].**

- `AUTH_ENABLED` exists in `featureFlags.ts` and `.env.example`, but no code reads it.
- There are no users, sessions, tokens, middleware guards, ownership columns or roles.
- Every endpoint is public. `GET /api/projects` returns **all** projects of **all** visitors. Any visitor who knows or guesses a project `id` can read the full analysis, retry agents or regenerate reports.
- `POST /api/projects` triggers up to 5 LLM calls per request with no rate limit and no CAPTCHA, which is a direct cost-abuse vector.
- CORS is `FRONTEND_URL` or `*`. The SSE route also sets `Access-Control-Allow-Origin` manually.

---

## 11. Environment variables

Names only. No values are recorded here.

### 11.1 Backend (read from `process.env`)

| Variable | Used by | Required | In `.env.example`? |
|---|---|---|---|
| `DATABASE_URL` | Prisma | Yes | Yes |
| `GEMINI_API_KEY` | `LLMClient` primary provider | One of Gemini or OpenAI-compatible | Yes |
| `GEMINI_MODEL` | `LLMClient` (default `gemini-1.5-flash`) | No | **No** |
| `OPENAI_COMPATIBLE_API_URL` | `LLMClient` fallback/primary base URL | One of the two | Yes |
| `OPENAI_API_KEY` | `LLMClient` (default placeholder `no-key`) | Yes if the URL is set | **No** |
| `OPENAI_MODEL` | `LLMClient` (default `gpt-4o-mini`) | No | **No** |
| `FRONTEND_URL` | CORS | Yes in production | Yes |
| `PORT` | `server.ts` (default 3001) | No | Yes |
| `NODE_ENV` | logger (pretty transport outside production), Prisma global cache | No | No |
| `FUNDING_AGENT_ENABLED`, `MENTOR_AGENT_ENABLED`, `PITCH_AGENT_ENABLED`, `AI_ADVISOR_ENABLED`, `AUTH_ENABLED` | `featureFlags` | No | Yes |
| `DATABASE_PROVIDER` | **nothing** | — | Yes (dead variable) |

The local `packages/backend/.env` currently sets: `DATABASE_PROVIDER`, `DATABASE_URL`, `OPENAI_COMPATIBLE_API_URL` (a Groq endpoint), `OPENAI_API_KEY` (set, plus a second key in a commented line) and `OPENAI_MODEL`. The Gemini path is therefore inactive locally, and `.env.example` describes a different provider from the one actually in use.

### 11.2 Frontend

None are read today. A production deployment needs one for the backend origin (see §20).

### 11.3 How `.env` is loaded

There is **no `dotenv` dependency and no explicit loader** [Verified: not in `package.json`, not in `node_modules`]. Environment values reach `process.env` in local dev only because the Prisma client reads `.env` files when it is instantiated [Inferred from Prisma behavior; not run]. This works by import-order luck: `lib/prisma` is imported before `LLMClient` and `featureFlags` read `process.env` at module load. In production, set variables in the host's environment, and do not rely on this.

---

## 12. Third-party APIs and integrations

| Service | Purpose | Notes |
|---|---|---|
| Google Gemini (`@google/generative-ai`) | Primary LLM | Code path exists; inactive in the current local `.env`. |
| OpenAI-compatible API (`openai` SDK) | Fallback or sole LLM | Currently points at Groq (`llama-3.3-70b-versatile`). |
| SQLite → (needed) PostgreSQL | Persistence | See §9. |
| Pino | Logging | Redaction not configured. |

User-submitted idea text is sent to these third-party LLMs. No consent notice or privacy statement exists in the product (see §18).

No payment, email, analytics, storage, auth or PDF integration is wired up. `@react-pdf/renderer` is installed but unused.

---

## 13. Build configuration, dependency graph, build order

### 13.1 Tooling

| Item | Setting |
|---|---|
| Package manager | npm workspaces (`packages/*`); Turbo 1.13.4; TypeScript 5.4.5 everywhere |
| Root `tsconfig.json` | commonjs, ES2022, strict, `composite: true`, `incremental: true`, `declaration` |
| `turbo.json` | `pipeline.build.dependsOn ["^build"]`, `outputs ["dist/**", ".next/**"]`; `test` depends on `^build`; no `globalEnv`/`env` keys |
| ESLint | Root `.eslintrc.js` with `root: true`, only `@typescript-eslint` + `prettier` |
| Node/npm used locally | not recorded (the shell output was unreadable); no `engines` field anywhere |

### 13.2 Package dependency graph (as declared in `package.json`)

```
@innovationos/shared     (no internal deps)
@innovationos/frontend ──► @innovationos/shared      (declared: "*")
@innovationos/backend  ──✗ @innovationos/shared      (NOT declared)
```

### 13.3 Actual import graph

```
backend  ──imports──► @innovationos/shared (INDUSTRIES at runtime; types)
frontend ──imports──► @innovationos/shared (INDUSTRIES at runtime; types)
```

**This mismatch is the key build-order defect.** Turbo derives `^build` ordering only from `dependencies`/`devDependencies`. Because the backend does not declare `@innovationos/shared`, Turbo is free to build the backend **before or concurrently with** `shared`.

### 13.4 Correct build order

1. `@innovationos/shared`: `tsc` → `packages/shared/dist` (JS and `.d.ts`)
2. Prisma client: `prisma generate` (needs `schema.prisma`)
3. `@innovationos/backend`: `tsc` (needs shared declarations and the generated Prisma client)
4. `@innovationos/frontend`: `next build` (needs shared types; also needs a working ESLint config)

Today only step 4's dependency on step 1 is expressed. Steps 2 and 3 are not.

### 13.5 TypeScript project references and path aliases

| Package | Setup | Issue |
|---|---|---|
| `shared` | `extends` root, `composite`, `rootDir ./src`, `outDir ./dist` | Fine. |
| `backend` | `references: [{path: "../shared"}]` **and** `paths: {"@innovationos/shared": ["../shared/src"]}` | With a reference, TypeScript redirects imports of `../shared/src/*.ts` to the referenced project's **output** `.d.ts`. If `shared/dist` is not built, `tsc` reports **TS6305**. `tsc` (not `tsc -b`) does not build references. |
| `backend` | `include: ["src/**/*"]` | Test files are compiled into `dist/` and `types: ["jest","node"]` is required at build time. |
| `frontend` | No `composite`, no `references`; `paths` points at `../shared/src` | Resolves shared **source** directly. Works locally, but it depends on files outside the app directory. |
| runtime (backend) | `tsc` does not rewrite `paths` | At runtime `require('@innovationos/shared')` resolves through the hoisted `node_modules` symlink to `packages/shared/dist/index.js`. `shared` must be built in the deployed image. Jest bypasses this with `moduleNameMapper`. |

### 13.6 Other build-configuration findings

- `turbo.json` `outputs` includes `.next/**`, which also caches `.next/cache`. Use `!.next/cache/**`.
- `pipeline` is Turbo 1.x syntax. Upgrading to Turbo 2 requires renaming it to `tasks`.
- No `prisma generate` hook (`postinstall` or build step) in any package.
- Frontend `test` script runs bare `jest` with **no jest config and no tests**; it exits non-zero ("No tests found"), so `turbo run test` fails.
- `*.tsbuildinfo` and `dist/` are gitignored, so a clean checkout (Vercel, CI) starts with no declaration output.

---

## 14. Steering document implementation matrix

All six files were read and are present in `.kiro/steering/`. `SteeringLoader` concatenates all of them (sorted by file name, each prefixed with `## Steering: <file>`) and `BaseAgent.init()` passes them as the **system context** for every agent LLM call. That is the main enforcement mechanism: **the policies are advisory text to the model**, and code enforces only a small subset.

**Legend:** ✅ implemented and enforced in code · 🟡 partial or prompt-only (not enforced) · ❌ missing

### 14.1 `scoring-methodology.md`

| Principle | Status | Evidence |
|---|---|---|
| Scores are integers 0–100 | ✅ | Zod `int().min(0).max(100)` in Validation and Feasibility. |
| Launch Readiness = round(T×0.25 + M×0.30 + F×0.20 + I×0.25) | ✅ | `scoringWeights.ts`; clamped; property-tested (formula and range). |
| Launch readiness computed in code, not by the LLM | ✅ | `FeasibilityEngine.execute` computes it and ignores any LLM value. |
| Feasibility innovation score taken from validation | ✅ | `getInnovationScoreFromDB()`. |
| Sub-factor weights (e.g. Uniqueness 30%) | 🟡 | Exist only as steering text; the LLM returns one number per dimension. No factor breakdown is stored or checked. |
| Six score dimensions defined (incl. Market Feasibility, Financial Feasibility) | 🟡 | Validation returns 4 scores and Feasibility returns 3. "Technical" is produced **twice** (validation `technicalFeasibilityScore` and feasibility `technicalScore`) and can disagree. |
| Interpretation bands (80–100 Excellent, 60–79 Good, 40–59 Fair, 20–39 Developing, 0–19 Early Stage) | ❌ | UI colors use thresholds 70 and 40 (`utils.ts`); no band label is ever shown. The thresholds do not match the table. |
| Scores < 40 carry a specific improvement path | 🟡 | `ScoreCard` shows a generic sentence for any score < 40. Nothing checks that a concrete path exists. |
| Methodology note per score | ❌ | Not displayed or stored. |

### 14.2 `explainability.md`

| Principle | Status | Evidence |
|---|---|---|
| Every score has an explanation of ≥ 50 words | 🟡 | Prompt asks for 50 words. Zod enforces `min(50)` **characters** for validation and `min(40)` characters for feasibility. A 10-word explanation passes. |
| Explanation references concrete elements of the idea | 🟡 | Prompt-only. |
| Every output section includes `dataSourceAttribution` | 🟡 | Required for Validation and Competitor. Feasibility requests it but **drops it** (no DB column). Roadmap has none. |
| Attribution is displayed to the user | ❌ | Not rendered on any page. |
| Do not claim real-time or proprietary data | 🟡 | Prompt-level only. The report disclaimer says "publicly available data and heuristic modelling", which overstates what an LLM-only system does. |
| Risk reasoning chain (factor → risk) | 🟡 | Risks have a free-text description. No schema field for reasoning. |
| AI disclaimer on outputs | 🟡 | Present only on the report page footer. Absent from the dashboard. |

### 14.3 `student-first.md`

| Principle | Status | Evidence |
|---|---|---|
| Plain language, jargon defined | 🟡 | Prompts ask for it; the UI uses unexplained terms ("Launch Readiness", "SWOT") with no glossary. |
| Constructive framing, strengths first | 🟡 | Prompt-only. |
| Low scores framed as growth areas | 🟡 | `ScoreCard` message for < 40; the colour scheme shows red for < 40. |
| Context for every score | 🟡 | One-line explanation clamped to 3 lines (`line-clamp-3`), so long explanations are truncated in the UI. |
| No elitist references | 🟡 | Prompt-only. |
| Explain startup concepts | ❌ | No educational layer in UI or schema. |

### 14.4 `ethical-ai.md`

| Principle | Status | Evidence |
|---|---|---|
| Non-discrimination / bias mitigation | 🟡 | Prompt-only. No bias test cases. |
| Include regional / non-English competitors | ❌ | Competitor prompt does not ask for regional competitors. |
| No fabricated competitors or statistics | 🟡 | Prompt says "real, well-known competitors where possible". No verification. The optional `url` field comes straight from the LLM with no URL validation and is rendered as a clickable link. |
| No assumed expensive infrastructure | 🟡 | Prompt-only. |
| Privacy: no PII beyond what the user submitted | 🟡 | Free text is stored and sent to third-party LLMs. No consent step. No PII scrubbing, no deletion endpoint. |
| Multilingual fairness | ❌ | Everything is English. |

### 14.5 `real-world-impact.md`

| Principle | Status | Evidence |
|---|---|---|
| Recommendations reference a concrete action | 🟡 | Prompt-only. Not validated. |
| Realistic timelines for a small team | 🟡 | Roadmap Zod checks ordering and `endWeek > startWeek` but sets no upper bound on weeks. |
| Measurable milestone completion criteria | 🟡 | Roadmap prompt requires "verifiable completion criteria"; not enforced. |
| First step within 7 days | ❌ | No field or prompt requirement in any agent. |
| Real funding programmes | ❌ | The funding agent is not implemented. |

### 14.6 `actionable-recommendations.md`

| Principle | Status | Evidence |
|---|---|---|
| Action verb → target outcome → next step | ❌ | Recommendations are `{title, description, impactRank}`. No schema or check for the three elements. |
| Ranked by impact | 🟡 | `impactRank ≥ 1` is validated and the report sorts by it. Ranks are not required to be unique or contiguous. |
| Approved verbs list | ❌ | Not in the prompts or in validation. |
| Next step in ≤ 7 days | ❌ | Missing. |
| Report recommendations keep their full text | ❌ | `ReportGenerator` stores only the **titles** as `keyRecommendations`, so descriptions and next steps are lost in the report. |

### 14.7 Summary

The steering layer is **loaded and sent on every call** (good), but of about 35 principles only roughly 5 are enforced by code (score range, launch-readiness formula, innovation-score reuse, ranking sort, steering injection). Most of the rest depend on the model complying. The cheapest high-value gaps: a real word-count check on explanations, a structured recommendation schema (verb, outcome, next step), a displayed interpretation band, rendering `dataSourceAttribution`, and persisting Feasibility attribution.

---

## 15. Test coverage

**Not executed in this audit (read-only).** Counts below come from reading the test files.

### 15.1 Backend (Jest 29 + ts-jest + fast-check)

Jest config lives in `packages/backend/package.json`: `testMatch **/__tests__/**/*.test.ts`, global setup that runs `prisma db push` against `prisma/test.db`, and `moduleNameMapper` pointing `@innovationos/shared` at `../shared/src`.

| Suite | Type | Known cases | Property-based |
|---|---|---|---|
| `lib/__tests__/prisma.test.ts` | Integration (real SQLite `test.db`) | 6 (unique constraint, cascade delete) | — |
| `config/__tests__/scoringWeights.test.ts` | Unit + PBT | 5 | 2 (formula equality, range) |
| `middleware/__tests__/validateBody.test.ts` | Unit | 5 | — |
| `middleware/__tests__/errorHandler.test.ts` | Unit | 4 | — |
| `agents/__tests__/parseJsonSafe.test.ts` | Unit | 27 (fences, sanitisation, extraction) | — |
| `agents/__tests__/ValidationAgent.test.ts` | Unit + PBT | 6 | 2 (score range, structure) |
| `agents/__tests__/CompetitorAgent.test.ts` | Unit + PBT | not fully enumerated | 1 |
| `agents/__tests__/RoadmapAgent.test.ts` | Unit + PBT | not fully enumerated | 2 |
| `agents/__tests__/FeasibilityEngine.test.ts` | Unit + PBT | at least 7 | 1 |
| `agents/__tests__/BaseAgent.test.ts` | Unit | not enumerated | — |
| `services/__tests__/AgentOrchestrator.test.ts` | Unit + PBT | 12 | 1 (retry idempotence) |
| `services/__tests__/HooksEngine.test.ts` | Unit + PBT | 13 | 1 (dispatch completeness) |
| `services/__tests__/ReportGenerator.test.ts` | Unit + PBT | 10 | 2 |
| `services/__tests__/SteeringLoader.test.ts` | Unit | 6 | — |

Totals: **15 suites, at least ~100 test cases, 12 property-based `fc.assert` calls across 8 files.** Counts for BaseAgent, CompetitorAgent and RoadmapAgent are not included in that total.

### 15.2 Gaps

| Area | Coverage |
|---|---|
| Route handlers (`projects`, `reports`, `sse`) | **None.** No supertest/HTTP tests. |
| `LLMClient` (Gemini → fallback logic) | **None.** |
| `SSEBroadcaster` | **None.** |
| `featureFlags` | None directly (mocked in HooksEngine tests). |
| `server.ts` wiring, CORS, hook directory path | **None.** (HooksEngine tests pass an explicit directory, so the default-path defect B-01 is invisible to them.) |
| Retry after a successful persist (unique-constraint failure, B-03) | **None.** |
| Full pipeline end to end (create → report) | **None.** |
| Prisma persistence of Competitor, Roadmap, Validation, Feasibility | Mocked or absent, so no DB-backed test per agent. |
| Coverage tooling | No `--coverage` configuration or thresholds. |

### 15.3 Frontend and shared

| Package | Status |
|---|---|
| `frontend` | **0 tests.** Dependencies for Jest, Testing Library, jest-axe, fast-check and Playwright are installed, but there is no Jest config, no test files, no Playwright config. `npm test` fails with "No tests found". |
| `shared` | **0 tests**, no test script. |

---

## 16. Implementation status by module

| Module | Status | Notes |
|---|---|---|
| Idea submission form and validation | **Complete** | Client and server schemas duplicated. |
| Project CRUD (create, list, get) | **Complete** (no update/delete, no auth) | |
| Validation agent | **Complete** | |
| Competitor agent | **Complete** | No URL validation. |
| Roadmap agent | **Complete** | |
| Feasibility engine | **Complete** | Attribution not persisted. |
| Report generation | **Complete** | Titles only. |
| Hooks engine | **Complete, with path defect** (B-01), `featureFlag` and `agentType` conditions cannot be combined (B-07) | |
| SSE live updates | **Works single-instance**; countdown is synthetic | |
| Retry | **Partial**: fails when prior output exists (B-03) | |
| Steering injection | **Complete** (see §14 for enforcement) | |
| Full report page | **Complete** but pending-state bug (F-01) | |
| PDF export | **Not implemented** (library installed) | |
| Auth, users, ownership | **Not implemented** | |
| Funding, mentor, pitch agents, AI advisor | **Not implemented** (flags and disabled hooks only) | |
| `ConversationHistory` | Schema stub only | |
| `/api/config` | Empty router | |
| Rate limiting, health check, graceful shutdown | **Not implemented** | |
| Frontend tests, CI, README, deployment config | **Not present** | |

---

## 17. Bugs, incomplete features, technical debt

IDs are referenced elsewhere. All are **[Verified in code]** and **[not reproduced at runtime]** unless noted.

### Bugs

| ID | Severity | Description |
|---|---|---|
| **B-01** | Critical | `HooksEngine.loadHooks()` default directory is `path.resolve(process.cwd(), '../../../.kiro/hooks')`. With `cwd = packages/backend` this resolves to the parent of the repository root, not `innovation-os/.kiro/hooks` (that would need `../../`). A missing directory only logs a warning and the server runs "without hooks". Since hooks are the **only** trigger for the pipeline, every project would stay `pending` forever. `SteeringLoader` uses `__dirname` and does not have this problem. Whether this fails on your machine depends on the working directory used to start the server (not verified; the Desktop folder is outside this workspace's file access). |
| **B-02** | High | In `runAgent`, `hooksEngine.dispatch('agent.completed')` runs **inside** the `try`. If report generation throws after the feasibility output is saved, the catch block marks the **feasibility** run as `failed`, even though it succeeded. |
| **B-03** | High | Agents persist with `create`, not `upsert`, against `@unique` columns (`projectId` on result tables, `[projectId, order]` on phases). Retrying any agent that already saved output (including the case in B-02) hits a unique-constraint error. Retrying an early agent also re-triggers the hook chain, which tries to re-create the downstream outputs and can flip already-completed agents to `failed`. |
| **B-04** | Medium | A server crash or restart during a run leaves `AgentRun.status = running`. The retry route returns `409` for `running`, so the run can never be recovered through the API. |
| **B-05** | Medium | Explanation length rules are character counts (`min(50)`, `min(40)`), while the steering file and prompt say words. |
| **B-06** | Medium | `POST /regenerate` swallows all errors; a client gets `202` even when generation will fail (for example, an agent not completed). |
| **B-07** | Low | `HooksEngine.evaluateConditions` returns early on `featureFlag` and ignores `agentType` when both are set. The disabled funding and pitch hooks specify both. |
| **F-01** | High | Pending-report bug in `api.request` (see §5). The UI shows an empty report with "Invalid Date" instead of the loading state, and stops polling. |
| **F-02** | Medium | `/projects` swallows backend errors and renders "No projects yet". |
| **F-03** | Medium | `completeText()` for the executive summary has no JSON-instruction, but the `OpenAI`-compatible path ignores `temperature`, so summaries are non-deterministic across providers. |

### Technical debt

- `shared` DTOs are not used by the frontend. Types are duplicated in multiple places, including a second `FullReportData`.
- JSON arrays stored as strings in SQLite columns and parsed in three places.
- `AgentRun.status`/`agentType`, `severity`, `priority`, `category` are untyped strings in the database.
- No pagination on list endpoints; no request size limits beyond Express defaults; no timeouts on LLM calls.
- Agent run order is encoded in JSON files rather than code, with no test that they are consistent with `AgentType`.
- Backend `tsc` build includes test files in `dist/`.
- Unused dependencies in both packages (listed in §5, §6).
- `featureFlags` read at import time, so they cannot change without a restart and are awkward to test.
- `logger` has no redaction configuration.
- 880-line dashboard page with inline sub-components.

---

## 18. Security and privacy assessment

### 18.1 Findings

| ID | Severity | Finding |
|---|---|---|
| **S-01** | **Critical** | `packages/backend/.env` contains real-looking third-party API keys, one active and one in a commented line. Both appeared in this audit's tool output. **Revoke and rotate both keys now**, even though `.env` is gitignored. Delete the commented-out key. |
| **S-02** | **Critical** | The only Git repository covering this folder is rooted at the home directory (§2). A mistaken `git add`/push could publish `.ssh`, `.aws`, browser data and the `.env` file. Create a dedicated repository inside `innovation-os` before any commit. |
| **S-03** | High | No authentication or authorization (§10). All user ideas are world-readable via `GET /api/projects`. |
| **S-04** | High | Unauthenticated, unlimited LLM-triggering endpoint. Cost and denial-of-wallet risk. |
| **S-05** | Medium | Competitor `url` from the LLM is stored without validation and rendered as `<a href>`. A model output of `javascript:...` is not blocked. React warns about `javascript:` URLs but does not remove them in this version. Hallucinated links also mislead users. |
| **S-06** | Medium | `cors({ origin: process.env.FRONTEND_URL \|\| '*' })` falls back to any origin. No `helmet`, no security headers, no HTTPS enforcement in the app layer. |
| **S-07** | Medium | User free text is sent to third-party LLMs with no notice or consent. The `ethical-ai` steering file calls for consent. No data-retention or deletion mechanism. |
| **S-08** | Medium | Prompt-injection surface: user-supplied fields are interpolated into prompts. Output is schema-validated, which limits impact, but no input sanitisation exists. |
| **S-09** | Low | Error responses are generic (good), but the error handler logs full `err` objects, and `AgentParseError` carries the raw LLM output. |
| **S-10** | Low | Dependencies are pinned, but no `npm audit`, Dependabot or SBOM process exists. |

### 18.2 Privacy summary

Ideas are stored in plaintext, indefinitely, under no user identity, and shared with LLM vendors. There is no cookie or analytics use today. For a product aimed at students (likely including minors), add a privacy notice, consent, and a delete-project capability before launch.

---

## 19. Vercel deployment failure investigation

**Caveat:** no Vercel build logs were available to me, and the repo contains no `vercel.json` or Vercel settings. The causes below are derived from the repository configuration and from the exact TypeScript error codes you reported. Confirm them against the Vercel build log.

### 19.1 TS6305 — "Output file `…/shared/dist/index.d.ts` has not been built from source file `…/shared/src/index.ts`"

**Mechanism [Inferred, high confidence].** The backend `tsconfig.json` has `references: [{path: "../shared"}]` and a `paths` alias to `../shared/src`. For a referenced project, TypeScript does not read the `.ts` source; it expects the referenced project's **emitted `.d.ts`**. If `packages/shared/dist` does not exist, you get TS6305.

**Why it happens on Vercel but not locally:**

1. Locally, `packages/shared/dist` already exists from earlier builds. It is gitignored, so a clean Vercel checkout does not have it.
2. `turbo run build` only builds `shared` first if a package depends on it. **`@innovationos/backend` does not list `@innovationos/shared` in its `package.json`** (§13.3), so Turbo does not order `shared#build` before `backend#build`, and the two can run in parallel.
3. The backend script is `tsc` (not `tsc -b`), and `tsc` never builds references.

If the Vercel project's build command only runs `tsc` or `next build` for one package, the same error appears for the same reason.

### 19.2 TS7006 — "Parameter implicitly has an 'any' type" in `CompetitorAgent`

**Candidate causes, in order of likelihood [Unverified]:**

1. **`prisma generate` never ran (most likely).** `CompetitorAgent.persistOutput` calls `prisma.$transaction(async (tx) => …)`. If the Prisma client has not been generated, `@prisma/client` exposes an untyped placeholder, so `$transaction` is `any` and `tx` receives no contextual type, producing TS7006. No script runs `prisma generate` (no `postinstall`, no build step), and Vercel installs fresh, so the generated client from your machine is not present. `ValidationAgent` has the identical `async (tx) =>` pattern, so you should expect the same error there, and TS2339 errors for `prisma.roadmapPhase`, `prisma.feasibilityScore` and similar.
2. **Upstream types unresolved because of the TS6305 failure.** If `@innovationos/shared` types cannot be resolved, `IdeaData` and `AgentType` become `any`. That alone produces TS2307/TS2305-style errors, not TS7006, but it can cascade.
3. **Zod types missing** (workspace hoisting differences). Less likely; `zod` is declared in the backend.

A secondary risk even after the type error is fixed: the generated client only includes a **Windows** query engine here. A Linux host must regenerate it on the target platform (§9.3).

### 19.3 Turbo build dependency ordering

Covered in §13.3–13.4. Summary of what is missing:

- Backend → shared dependency is undeclared, so no `^build` edge.
- There is no `prisma generate` task before `build`.
- `test` depends on `^build`, but the backend Jest config maps shared to source, so the extra build is wasted there.

### 19.4 Project references and path aliases

Covered in §13.5. The backend uses **both** references and a `paths` alias to the same project, which is the combination that triggers TS6305 when `dist` is absent. The frontend uses only `paths` to the shared **source**, which bypasses `dist` but reaches outside the package directory.

### 19.5 Next.js frontend build

The saved `packages/frontend/.turbo/turbo-build.log` shows:

- "Compiled successfully" then **"Failed to compile"** during linting.
- Errors: `Definition for rule 'react-hooks/exhaustive-deps' was not found` in `projects/[id]/page.tsx` and `projects/[id]/report/page.tsx`.
- Warning: "The Next.js plugin was not detected in your ESLint configuration."

**Cause [Verified from the log, consistent with config]:** the frontend has no `.eslintrc`, so `next build` picks up the **root** `.eslintrc.js` (`root: true`), which has no Next or React Hooks plugin. Two `// eslint-disable-next-line react-hooks/exhaustive-deps` comments then reference an undefined rule, and the build aborts. No `.next/BUILD_ID` exists, which agrees with a failed production build. The log may be from an older run; the current state of the config matches it.

Further Next.js issues for production:

- `next.config.mjs` rewrites `/api/*` to `http://localhost:3001`, so every API call from a deployed frontend goes to a host that does not exist.
- `projects/page.tsx` server-side fetch uses the same hard-coded URL.
- SSE through a Vercel rewrite to an external origin is a risk (proxy buffering and duration limits); a direct browser connection to the backend origin avoids it [Unverified].
- The frontend resolves `@innovationos/shared` through a `paths` alias to files outside `packages/frontend`. Vercel must be allowed to include files outside the Root Directory (the default for monorepos), and `shared` may need to be listed for transpilation if resolved from source in a clean environment [Unverified].

### 19.6 Prisma production database configuration

Covered in §9.3. Blocking items: SQLite file storage, hard-coded provider, Windows-only engine, no `generate` or `migrate deploy` step, SQLite-specific migration.

---

## 20. Required deployment architecture

The repository is **two deployable applications plus one build-time library**. They must be hosted separately.

```
                       ┌─────────────────────────────┐
 Browser ─────────────►│ Vercel: @innovationos/frontend │  static + SSR (Next.js)
   │                   └──────────────┬──────────────┘
   │  REST + SSE (HTTPS, CORS)        │ server-side fetches (/projects)
   └──────────────────────────────────▼
                       ┌─────────────────────────────┐
                       │ Persistent Node host         │  Render / Railway / Fly.io / VM / container
                       │ @innovationos/backend        │  long-lived process, one instance
                       │  + .kiro/steering + .kiro/hooks shipped alongside
                       └──────────────┬──────────────┘
                                      │
                    ┌─────────────────┴───────────────┐
                    ▼                                 ▼
          Managed PostgreSQL                  LLM APIs (Gemini / OpenAI-compatible)
          (Neon / Supabase / Railway / RDS)
```

### 20.1 Frontend on Vercel

| Setting | Required value |
|---|---|
| Git repo | A repository rooted at `innovation-os` (§2) |
| Root Directory | `packages/frontend`, with "Include source files outside of the Root Directory" enabled |
| Install | `npm install` at the monorepo root (workspaces) |
| Build | Must build `@innovationos/shared` first, then `next build`, e.g. via Turbo filtered to the frontend and its dependencies |
| ESLint | A frontend ESLint config that includes `next` and `react-hooks`, or build lint disabled |
| Env | A variable for the backend origin; rewrites and the server-side fetch must read it instead of `localhost` |
| Output | `.next` |

### 20.2 Backend on a persistent host (not Vercel)

Reasons the backend does not belong on Vercel serverless:

1. **SSE** needs long-lived connections.
2. **Background work after the HTTP response**: the whole analysis runs as a floating promise started after `201`. Serverless platforms freeze or stop a function once it returns.
3. A pipeline of 4–5 sequential LLM calls (minutes) exceeds typical function duration limits.
4. `SSEBroadcaster` keeps subscribers **in process memory**; across multiple instances a client connected to instance A never sees events from instance B.
5. The SQLite file cannot persist.

| Requirement | Detail |
|---|---|
| Runtime | Node 20; one always-on instance (scale-out needs Redis pub/sub for SSE and a job queue) |
| Build | `shared` build → `prisma generate` (on the target OS) → `tsc` |
| Start | `prisma migrate deploy` then `node dist/server.js` |
| Files shipped | `packages/backend/dist`, `packages/shared/dist`, `prisma/`, **`.kiro/steering/*.md` and `.kiro/hooks/*.json`** at the path the code resolves, or code changed to accept an env-configured path (B-01) |
| Env | `DATABASE_URL` (Postgres), LLM keys, `FRONTEND_URL` = exact Vercel origin, `PORT`, `NODE_ENV=production` |
| Database | Managed PostgreSQL; Prisma provider changed to `postgresql`; new baseline migration |
| Health | Add a `/health` endpoint for the host's probe |

### 20.3 Local development

`npm run dev` runs `turbo run dev`: shared `tsc --watch`, backend `ts-node-dev --transpile-only` on :3001, frontend `next dev -p 3000`. The localhost rewrite is correct for this mode only.

---

## 21. Deployment blockers

| # | Blocker | Severity | Section |
|---|---|---|---|
| D-1 | No Git repository at `innovation-os`; the active repo is the home directory, with no commits | Critical | §2 |
| D-2 | API keys in `.env` exposed; must be rotated | Critical | §18 |
| D-3 | Backend does not declare `@innovationos/shared`; Turbo cannot order builds (TS6305) | Critical | §19.1 |
| D-4 | No `prisma generate` in any build path (TS7006 and missing model types) | Critical | §19.2 |
| D-5 | Frontend `next build` fails on ESLint config | Critical | §19.5 |
| D-6 | Frontend hard-coded `localhost:3001` in rewrite and server fetch | Critical | §5, §19.5 |
| D-7 | SQLite and a Windows-only Prisma engine; SQLite-specific migration | Critical | §9.3 |
| D-8 | Hook directory path resolves incorrectly (pipeline may never start) | Critical | B-01 |
| D-9 | `.kiro/steering` and `.kiro/hooks` must be present on the backend host (otherwise steering is silently skipped, and hooks do not run) | High | §7, §20.2 |
| D-10 | No auth, rate limiting or abuse control on LLM endpoints | High | §10, S-04 |
| D-11 | Backend cannot run on Vercel serverless; no host chosen | High | §20 |
| D-12 | Frontend `npm test` fails (no config, no tests) → `turbo run test` fails in CI | Medium | §13.6 |
| D-13 | No `vercel.json`, CI workflow, README, Dockerfile or health check | Medium | §3 |
| D-14 | SSE through a rewrite proxy is untested; the `dist` includes test files; no `engines` field | Low | §19.5 |

---

## 22. Prioritized recommendations

Audit only. Nothing below has been implemented.

### Critical (do before any deployment or commit)

1. **Rotate both API keys** found in `packages/backend/.env`; delete the commented-out key; confirm no copy exists elsewhere.
2. **Create a Git repository inside `innovation-os`** (`git init` in that folder) and verify `git rev-parse --show-toplevel` returns the project folder before staging anything. Do not stage from the home directory. Remove or re-point the `origin` remote, which refers to an unrelated repo.
3. **Add `"@innovationos/shared": "*"` to the backend's `dependencies`**, so Turbo builds shared first. Use `tsc -b` for the backend (or ensure shared is built first) to eliminate TS6305.
4. **Add `prisma generate`** as a `postinstall` or as a build step that runs before `tsc`, and set Prisma `binaryTargets` for the host OS. This is the expected fix for TS7006.
5. **Fix the frontend ESLint setup**: add `packages/frontend/.eslintrc.json` extending `next/core-web-vitals`, or remove the stale `eslint-disable` comments. Verify with a real `next build` that produces `BUILD_ID`.
6. **Replace every hard-coded `localhost:3001`** (rewrite and server-side fetch) with an environment-driven backend URL.
7. **Fix the hooks directory resolution** (B-01), preferably relative to `__dirname` like `SteeringLoader`, or from an env variable, and add a startup check that logs an **error** (or refuses to start) when zero hooks load.
8. **Move to PostgreSQL** for any hosted environment; regenerate migrations; document `migrate deploy`.

### High

9. Fix retry semantics: use `upsert` (or delete-then-create) in agents; move `dispatch` out of the success `try`, so a downstream failure cannot mark a successful agent as failed (B-02, B-03).
10. Fix the pending-report handling in `api.request` so a `202` with `data:null` returns `null` (F-01).
11. Add authentication (even simple session or magic-link) with project ownership, per-user listing and delete; add rate limiting and per-user quotas on `POST /projects`.
12. Choose and document the backend host; add a `/health` endpoint, graceful shutdown, and recovery of stuck `running` runs on boot (B-04).
13. Commit a deployment config: `vercel.json` (or project settings docs) for the frontend; a Dockerfile or platform config for the backend.
14. Add HTTP-level tests (supertest) for all routes, plus an end-to-end pipeline test with a stubbed LLM.

### Medium

15. Enforce the steering rules that are currently only advisory: word-based explanation minimums, structured recommendations (`verb`, `outcome`, `nextStep7Days`), unique contiguous `impactRank`, and persist and display `dataSourceAttribution` (including Feasibility).
16. Show interpretation bands (Excellent … Early Stage) and align colour thresholds with the scoring table; remove duplicated "technical feasibility" or define which one is authoritative.
17. Validate competitor URLs (`https?://` only) and render links defensively; consider labelling competitors as "AI-suggested, verify independently".
18. Add `helmet`, restrict CORS to the exact frontend origin (no `*` fallback), set body-size and LLM-call timeouts, and configure Pino redaction.
19. Add a privacy notice and consent for sending ideas to LLM providers; add delete-project.
20. Add frontend tests (the dependencies are already installed) and a working `test` script, or remove the script so `turbo run test` passes; add a CI workflow running lint, type-check, build and tests.
21. Replace `<a href>` with `next/link`; add `loading.tsx`, `error.tsx` and `not-found.tsx`.
22. Document environment variables fully in `.env.example` (add `GEMINI_MODEL`, `OPENAI_API_KEY`, `OPENAI_MODEL`; remove `DATABASE_PROVIDER`); add a root `README.md`.

### Low

23. Remove unused dependencies (`swr`, `lucide-react`, `class-variance-authority`, `@react-pdf/renderer`, Playwright and jest-axe if unused), or implement the features they were for.
24. Exclude `__tests__` from the production `tsc` build; add `engines` (Node 20); update `turbo.json` outputs (`!.next/cache/**`) and plan the Turbo 2 `tasks` rename.
25. Use shared DTO types in the frontend; consolidate duplicate `FullReportData` and hook types; promote string columns to Prisma enums on PostgreSQL.
26. Combine `featureFlag` and `agentType` conditions in the hooks engine (B-07); add pagination to `GET /projects`.
27. Replace the synthetic 60-second countdown with a real estimate or remove it; schedule the unused SSE `heartbeat()` to keep proxies from closing idle streams.

---

## 23. Audit limitations and verification

- **Not run:** `npm test`, `tsc`, `next build`, `prisma` commands, or the application. These would modify `test.db`, `dist/`, `.next/` and `*.tsbuildinfo`. All statements about runtime behaviour are therefore **[Inferred]** unless marked otherwise.
- **Vercel:** no Vercel logs or dashboard settings were available, so §19 explains probable causes from the code and error codes. Confirm against the actual build output.
- **Test counts:** the search tool truncated results for some suites. Exact totals for `BaseAgent`, `CompetitorAgent`, `RoadmapAgent` and the tail of `FeasibilityEngine` were not enumerated.
- **Hook path (B-01):** computed from the source and the folder layout. The folder above `Desktop` was outside this workspace's file access, so the "directory does not exist" outcome was not directly observed.
- **Shell output** from the first attempts was garbled by the terminal, so Node/npm versions were not captured.
- **Secrets:** only variable **names** and set/unset status were used. No secret values are reproduced in this file. The two keys displayed in earlier tool output should be considered exposed (S-01).
- **Git:** after finding that the git root is the home directory, no further Git commands were run.
