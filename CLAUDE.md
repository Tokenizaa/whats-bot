# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**WhatsBot** (also branded as "WA Connect") is a full-stack WhatsApp automation platform built with React + TypeScript (frontend) and Express + Node.js (backend). It supports dual WhatsApp providers:

- **Meta Cloud API (Official WABA)** — Enterprise-grade, no-blocking, template-based messaging
- **Baileys (WhatsApp Web Multi-Device)** — QR code pairing, unlimited messaging via socket

Key features: CRM Kanban (pipeline/leads), multi-agent chat inbox, product catalog, official templates, WhatsApp Flows, campaigns, automations engine, AI chatbot (Gemini), webhooks, real-time SSE updates, and SQLite persistence with cross-platform auto-installer.

---

## Architecture

### Monorepo Structure (Single Process)
```
├── server.ts                 # Express server + Vite dev middleware (entry point)
├── src/
│   ├── main.tsx              # React root
│   ├── App.tsx               # Main app shell, state, routing via tabs
│   ├── services/api.ts       # Frontend API client (fetch wrappers)
│   ├── components/           # 20+ view components (DashboardView, ChatView, KanbanView, etc.)
│   ├── types/index.ts        # All TypeScript interfaces (single source of truth)
│   └── server/               # Backend modules (run in same process)
│       ├── db.ts             # DatabaseService (SQLite + in-memory cache)
│       ├── whatsapp-engine.ts # WhatsAppEngine (dual provider, automations, webhooks)
│       ├── ai-service.ts     # AIService (Gemini + heuristic fallback)
│       └── sqlite-bootstrap.ts # Platform detection, schema, WAL/DELETE journal mode
├── data/                     # SQLite database file (waconnect.sqlite)
├── sessions/                 # Baileys auth credentials (per instance)
├── vite.config.ts            # Vite + Tailwind v4 + React plugin
└── tsconfig.json             # Strict TS, path aliases (@/*)
```

### Data Flow
- **Frontend** → `api.ts` → REST `/api/*` → **Express (server.ts)** → **DatabaseService (db.ts)** → **SQLite**
- **Real-time**: Server-Sent Events (`/api/events`) via `EventEmitter` in `whatsapp-engine.ts`
- **WhatsApp Engine** handles both providers, automations, chatbot, webhook dispatch

### Key Design Decisions
- **Single SQLite file** with JSON columns for flexible schemas (`data_json` TEXT)
- **In-memory cache** (`this.data`) synced to SQLite on every write (simple, no ORM)
- **No background workers** — automations/webhooks run inline with `setTimeout` simulation
- **Dual provider abstraction**: `IWhatsAppProvider` interface, `WhatsAppEngine` implements both
- **24-hour window enforcement** for Cloud API text messages (requires templates outside window)

---

## Commands

```bash
# Development
npm run dev          # Start dev server (tsx server.ts + Vite HMR)
npm run build        # Production build (vite build)
npm run start        # Production start (tsx server.ts)
npm run preview      # Vite preview

# Database
npm run db:init      # Initialize/reinstall SQLite (runs scripts/install-sqlite.mjs)
npm run db:install   # Alias for db:init

# Code Quality
npm run lint         # TypeScript type-check only (tsc --noEmit)
npm run clean        # Remove dist/ and server.js
```

### Running Tests
No test framework configured. The project uses manual verification via the running app.

---

## Important Files & Patterns

### Type Definitions (`src/types/index.ts`)
**Single source of truth** for all entities. Key types:
- `WhatsAppInstance` — provider, status, Cloud API fields (wabaId, phoneNumberId, qualityRating)
- `ChatMessage` — supports text, template, product, interactive, flow, media
- `Conversation` — includes 24h window tracking (`isWindowOpen`, `windowExpiresAt`)
- `Lead` / `Pipeline` / `PipelineStage` — Kanban CRM
- `AutomationRule` — trigger + actions (send_message, create_lead, move_lead, trigger_webhook, etc.)
- `WabaPhoneNumber` — linked phone numbers with Baileys profile sync
- `SqliteEnvironmentInfo` — diagnostics for cross-platform SQLite

### Database (`src/server/db.ts`)
- `DatabaseService` class — singleton exported as `db`
- **Load strategy**: reads from SQLite → falls back to legacy JSON migration → seeds defaults
- **Write strategy**: `syncAllToSqlite()` does `DELETE FROM` + `INSERT` for all tables in a transaction
- **Indexes** on `phone`, `conversation_id`, `instance_id`, `stage_id`
- **Diagnostics**: `getSqliteDiagnostics()` returns platform, journal mode, table row counts

### WhatsApp Engine (`src/server/whatsapp-engine.ts`)
- `WhatsAppEngine` implements `IWhatsAppProvider`
- **Cloud API**: instant connect (no QR), webhook-based, template enforcement
- **Baileys**: QR code pairing (`qrcode` lib), session persisted to `sessions/{instanceId}/`
- **Automations**: `processAutomations()` runs on inbound messages (contact_created, keyword_matched, etc.)
- **Chatbot**: `processChatbot()` handles menu options + AI fallback (Gemini or heuristic)
- **Webhooks**: HMAC-SHA256 signed, retry logic, logs stored in `webhook_logs`

### AI Service (`src/server/ai-service.ts`)
- Uses `@google/genai` (Gemini 2.5 Flash)
- Falls back to keyword-based heuristic when API key missing or quota exceeded
- System prompt configurable via `ChatbotConfig.aiPrompt`

### SQLite Bootstrap (`src/server/sqlite-bootstrap.ts`)
- `detectPlatformEnvironment()` — Windows / WSL / Linux / macOS detection
- **WAL vs DELETE journal mode**: WAL on native FS, DELETE on WSL `/mnt/` mounts (mmap issues)
- `resolvePersistentStorageDir()` — respects `SQLITE_STORAGE_DIR` env, falls back to OS-standard dirs
- Schema: 19 tables with JSON columns + indexes

### Frontend API (`src/services/api.ts`)
- Thin fetch wrappers for all REST endpoints
- Error handling: throws on non-ok responses with parsed error message

### UI Components (`src/components/`)
Each view is a self-contained component receiving data + callbacks via props:
- `DashboardView` — analytics cards, instance status, recent logs
- `ChatView` — conversation list + message thread, send toolbar (text/template/product/interactive/flow)
- `KanbanView` — drag-and-drop leads across pipeline stages
- `InstancesView` — dual provider setup (Cloud API form vs Baileys QR)
- `CatalogView` / `TemplatesView` / `FlowsView` / `CampaignsView` — CRUD grids
- `BusinessProfileView` — sync profile to Cloud API and/or Baileys
- `AutomationsView` — visual rule builder (trigger + actions)
- `ChatbotView` — config + menu options + AI prompt editor
- `CommandPalette` — Cmd/Ctrl+K global search/navigation

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `GEMINI_API_KEY` | No | Enables AI chatbot replies (injected by AI Studio at runtime) |
| `APP_URL` | No | Self-referential URL for webhooks/OAuth (injected by AI Studio) |
| `SQLITE_STORAGE_DIR` | No | Custom persistent SQLite directory (auto-detected if omitted) |
| `PORT` | No | Server port (default 3000) |
| `NODE_ENV` | No | `production` enables static file serving from `dist/` |
| `DISABLE_HMR` | No | Set to `true` to disable Vite HMR (AI Studio sets this) |

---

## Development Notes

### Adding New Entity Types
1. Add interface to `src/types/index.ts`
2. Add table to `SQLITE_TABLES` and schema in `sqlite-bootstrap.ts`
3. Add CRUD methods to `DatabaseService` in `db.ts`
4. Add REST endpoints in `server.ts`
5. Add API methods in `src/services/api.ts`
6. Create/update view component in `src/components/`
7. Wire into `App.tsx` state + tab routing

### Cross-Platform SQLite Gotchas
- **WSL on `/mnt/c/...`**: Forces `DELETE` journal mode (WAL fails on DrvFs)
- **Windows**: Uses `%LOCALAPPDATA%\WAConnect\data` if project dir not writable
- **Linux/macOS**: Uses `$XDG_DATA_HOME/waconnect/data` or `~/.local/share/waconnect/data`
- Run `npm run db:init` after pulling changes that modify schema

### Baileys Session Persistence
- Credentials stored in `sessions/{instanceId}/creds.json`
- `business-profile.json` caches profile sync commands
- Deleting `creds.json` forces re-pairing (QR code)

### Cloud API 24-Hour Window
- Enforced in `whatsappEngine.sendMessage()` for `type === 'text'`
- `Conversation.isWindowOpen` computed from `lastCustomerMessageAt`
- Outside window: must use `sendTemplate()` with approved template

---

## Common Tasks

### Run locally with hot reload
```bash
npm run dev
# Opens on http://localhost:3000
```

### Type-check only
```bash
npm run lint
```

### Reset database to seed state
```bash
rm data/waconnect.sqlite
npm run db:init
npm run dev
```

### Add a new automation trigger/action
1. Update `AutomationTrigger` / `AutomationAction` unions in `types/index.ts`
2. Add handling in `processAutomations()` in `whatsapp-engine.ts`
3. Update `AutomationsView` form options

### Configure AI chatbot
- Set `GEMINI_API_KEY` in environment (AI Studio Secrets panel)
- Edit prompt in Settings → Chatbot or via `PUT /api/chatbot`

---

## API Endpoints Reference (Key)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/instances` | List WhatsApp instances |
| POST | `/api/instances` | Create instance (baileys) |
| POST | `/api/instances/meta-setup` | Create Cloud API instance |
| POST | `/api/instances/:id/connect` | Generate QR / connect |
| POST | `/api/instances/:id/confirm-pairing` | Complete Baileys pairing |
| GET | `/api/conversations` | List conversations |
| GET | `/api/messages/:conversationId` | Get messages |
| POST | `/api/messages/send` | Send text/media |
| POST | `/api/messages/send-template` | Send approved template |
| POST | `/api/messages/send-product` | Send catalog product |
| POST | `/api/messages/send-interactive` | Send buttons/list |
| POST | `/api/messages/send-flow` | Send WhatsApp Flow |
| GET | `/api/leads` | List leads |
| POST | `/api/leads` | Create lead |
| POST | `/api/leads/:id/move` | Move lead to stage |
| GET | `/api/catalog` | List products |
| GET | `/api/templates` | List templates |
| GET | `/api/flows` | List flows |
| GET | `/api/campaigns` | List campaigns |
| POST | `/api/campaigns/:id/start` | Start campaign |
| GET | `/api/events` | SSE real-time stream |
| GET | `/api/health` | Health + SQLite diagnostics |

---

## Git & Commit Conventions

- Main branch: `main`
- Commit format: Conventional commits (`feat:`, `fix:`, `chore:`, etc.)
- Co-authored-by line added automatically by Claude Code