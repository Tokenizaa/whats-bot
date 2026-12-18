# Baileys Integration Inventory Classification

**Project:** WhatsBot (WA Connect)  
**Date:** 2026-12-17  
**Branch:** rebuild/baileys-from-scratch  
**Purpose:** Complete inventory of all files referencing Baileys, classified per reconstruction prompt section 2

---

## Classification Legend

| Category | Symbol | Meaning |
|----------|--------|---------|
| **Exclusive** | 🔴 | Only Baileys logic, must be completely rewritten |
| **Shared** | 🟡 | Mix of Baileys + other logic, needs surgical separation |
| **Independent** | 🟢 | No Baileys dependency, preserve as-is |
| **Obsolete** | ⚫ | Dead code / legacy patterns to remove |

---

## 1. Backend Core Files

| File Path | Lines | Classification | Responsibility | Dependencies | Action |
|-----------|-------|----------------|----------------|--------------|--------|
| `src/server/whatsapp-engine.ts` | 1636 | 🔴 **Exclusive** | **MAIN Baileys integration** - WhatsAppEngine class implementing IWhatsAppProvider, connection lifecycle, QR generation, message send/receive, automations, chatbot, webhooks, SSE events | `@whiskeysockets/baileys`, `qrcode`, `node:sqlite`, `events`, `crypto`, internal: db.ts, types, ai-service | **REWRITE from scratch** - Split into 12 modules per architecture spec |
| `src/server/db.ts` | 1603 | 🟡 **Shared** | DatabaseService - SQLite persistence with in-memory cache, CRUD for all entities (instances, messages, contacts, conversations, leads, etc.) | `node:sqlite` (native), `better-sqlite3` (fallback), internal: types, sqlite-bootstrap | **PRESERVE & EXTEND** - Add tables for new schema (message delivery tracking, session state, etc.), keep non-Baileys CRUD intact |
| `src/server/sqlite-bootstrap.ts` | 586 | 🟢 **Independent** | Cross-platform SQLite initialization, platform detection (Windows/WSL/Linux/macOS), WAL vs DELETE journal mode, schema creation (19 tables) | `node:sqlite`, `better-sqlite3`, `fs`, `path`, `os` | **PRESERVE** - No Baileys dependency, extend schema only |
| `src/server/ai-service.ts` | ~300 | 🟢 **Independent** | AIService - Gemini 2.5 Flash integration + heuristic fallback for chatbot replies | `@google/genai`, internal: types (ChatbotConfig) | **PRESERVE** - No Baileys dependency |
| `src/server/auth.ts` | 140 | 🟢 **Independent** | JWT authentication, PBKDF2 password hashing, role-based permissions | `crypto`, `jsonwebtoken`, internal: types | **PRESERVE** - No Baileys dependency |
| `server.ts` | 985 | 🟡 **Shared** | Express server + Vite middleware, ALL API endpoints (/api/*), SSE endpoint, health check | `express`, `vite`, `cors`, internal: whatsapp-engine, db, auth, ai-service, types | **SURGICAL SEPARATION** - Extract Baileys-specific endpoints to new router, preserve non-Baileys endpoints |

---

## 2. Frontend Components (Baileys-Specific)

| File Path | Lines | Classification | Responsibility | Dependencies | Action |
|-----------|-------|----------------|----------------|--------------|--------|
| `src/components/InstancesView.tsx` | 543 | 🔴 **Exclusive** | Instance management UI - QR Code modal, connection status badges, test message modal, connect/disconnect/restart/delete buttons | `react`, `lucide-react`, internal: api.ts, types (WhatsAppInstance, InstanceStatus) | **REWRITE** - Adapt to new state machine events, new API contracts |
| `src/components/ChatView.tsx` | 896 | 🟡 **Shared** | Chat interface - conversation list, message thread, send toolbar (text/template/product/interactive/flow), 24h window indicator | `react`, `lucide-react`, internal: api.ts, types (Conversation, ChatMessage, Contact, Lead, ProductItem) | **PRESERVE & ADAPT** - Message sending already abstracted via api.ts, update status indicators for new delivery states |
| `src/components/DashboardView.tsx` | ~300 | 🟢 **Independent** | Analytics cards, instance status summary, recent logs | internal: api.ts, types | **PRESERVE** |
| `src/components/KanbanView.tsx` | ~400 | 🟢 **Independent** | CRM Kanban - drag-drop leads across pipeline stages | internal: api.ts, types | **PRESERVE** |
| `src/components/ContactsView.tsx` | ~250 | 🟢 **Independent** | Contact list management | internal: api.ts, types | **PRESERVE** |
| `src/components/AutomationsView.tsx` | ~500 | 🟡 **Shared** | Visual automation rule builder (trigger + actions) | internal: api.ts, types (AutomationRule, AutomationTrigger, AutomationAction) | **PRESERVE & ADAPT** - Triggers/actions may change with new engine |
| `src/components/ChatbotView.tsx` | ~400 | 🟢 **Independent** | Chatbot config, menu options, AI prompt editor | internal: api.ts, types (ChatbotConfig) | **PRESERVE** |
| `src/components/CampaignsView.tsx` | ~400 | 🟡 **Shared** | Campaign management, uses instances for sending | internal: api.ts, types (Campaign, WhatsAppInstance) | **PRESERVE & ADAPT** - Instance selection for sending |
| `src/components/CatalogView.tsx` | ~300 | 🟢 **Independent** | Product catalog CRUD | internal: api.ts, types (ProductItem) | **PRESERVE** |
| `src/components/TemplatesView.tsx` | ~300 | 🟢 **Independent** | Template management (Cloud API) | internal: api.ts, types | **PRESERVE** |
| `src/components/FlowsView.tsx` | ~300 | 🟢 **Independent** | WhatsApp Flows management | internal: api.ts, types | **PRESERVE** |
| `src/components/WebhooksView.tsx` | ~300 | 🟢 **Independent** | Webhook endpoint CRUD + logs | internal: api.ts, types (WebhookEndpoint, WebhookLog) | **PRESERVE** |
| `src/components/BusinessProfileView.tsx` | ~300 | 🟡 **Shared** | Sync profile to Cloud API and/or Baileys | internal: api.ts, types | **PRESERVE & ADAPT** - Baileys profile sync logic |
| `src/components/SettingsView.tsx` | ~250 | 🟢 **Independent** | General settings | internal: api.ts, types | **PRESERVE** |
| `src/components/UsersView.tsx` | ~200 | 🟢 **Independent** | User management | internal: api.ts, types | **PRESERVE** |
| `src/components/LogsView.tsx` | ~200 | 🟢 **Independent** | System logs viewer | internal: api.ts, types (SystemLogEntry) | **PRESERVE** |
| `src/components/SdkDocsView.tsx` | ~200 | 🟢 **Independent** | API documentation viewer | `react` | **PRESERVE** |
| `src/components/CommandPalette.tsx` | ~300 | 🟢 **Independent** | Global search/navigation (Cmd/Ctrl+K) | `react`, internal: types | **PRESERVE** |
| `src/components/Layout.tsx` | ~200 | 🟢 **Independent** | Main layout shell, tab navigation | `react`, `lucide-react` | **PRESERVE** |

---

## 3. Shared Types & Services

| File Path | Lines | Classification | Responsibility | Dependencies | Action |
|-----------|-------|----------------|----------------|--------------|--------|
| `src/types/index.ts` | 434 | 🟡 **Shared** | **Single source of truth** - All TypeScript interfaces (WhatsAppInstance, ChatMessage, Conversation, Lead, Pipeline, AutomationRule, ChatbotConfig, WebhookEndpoint, AuthUser, etc.) | None (pure types) | **EXTEND** - Add new types for: SessionState, MessageDeliveryState, ReconnectionConfig, ProviderCapability, etc. |
| `src/services/api.ts` | 469 | 🟡 **Shared** | Frontend API client - fetch wrappers for all REST endpoints | `fetch` | **EXTEND** - Add methods for new endpoints (session state, delivery receipts, reconnection control) |
| `src/main.tsx` | ~30 | 🟢 **Independent** | React root entry point | `react`, `react-dom`, `App` | **PRESERVE** |
| `src/App.tsx` | 990 | 🟡 **Shared** | Main app shell, global state, auth, SSE connection, data fetching, tab routing | `react`, internal: all views, api.ts, types | **PRESERVE & ADAPT** - Update SSE event handling for new event types, instance state sync |

---

## 4. Configuration & Build

| File Path | Lines | Classification | Responsibility | Dependencies | Action |
|-----------|-------|----------------|----------------|--------------|--------|
| `package.json` | ~80 | 🟡 **Shared** | Dependencies, scripts | npm | **UPDATE** - Verify @whiskeysockets/baileys@^7.2.2, add any new deps (e.g., for state machine, retry logic) |
| `tsconfig.json` | ~40 | 🟢 **Independent** | TypeScript config (strict, path aliases @/*) | TypeScript | **PRESERVE** |
| `vite.config.ts` | ~50 | 🟢 **Independent** | Vite + Tailwind v4 + React plugin | Vite, Tailwind | **PRESERVE** |
| `tailwind.config.js` / CSS | ~30 | 🟢 **Independent** | Tailwind v4 configuration | Tailwind | **PRESERVE** |

---

## 5. Database Schema (sqlite-bootstrap.ts - 19 Tables)

| Table | Classification | Current Columns | Required Changes |
|-------|----------------|-----------------|------------------|
| `instances` | 🟡 Shared | id, name, provider, status, phone, waba_id, phone_number_id, access_token, data_json, created_at, updated_at | Add: `session_state`, `reconnection_config`, `last_sync_at`, `provider_version` |
| `contacts` | 🟢 Independent | id, phone, name, push_name, profile_pic_url, is_business, is_wa_contact, data_json, created_at, updated_at | No change |
| `conversations` | 🟡 Shared | id, instance_id, contact_id, phone, last_message_id, unread_count, is_window_open, window_expires_at, last_customer_message_at, assigned_agent_id, status, data_json, created_at, updated_at | Add: `session_state_ref` |
| `messages` | 🟡 Shared | id, conversation_id, instance_id, from_me, phone, type, content, media_url, mime_type, status, timestamp, message_id, context_id, data_json, created_at, updated_at | **MAJOR EXTEND**: Add `delivery_status` (pending/sent/delivered/read/failed/delivery_unknown), `baileys_msg_key`, `retry_count`, `sent_at`, `delivered_at`, `read_at`, `failed_at`, `failure_reason` |
| `pipelines` | 🟢 Independent | id, name, is_default, data_json, created_at, updated_at | No change |
| `pipeline_stages` | 🟢 Independent | id, pipeline_id, title, position, color, data_json, created_at, updated_at | No change |
| `leads` | 🟢 Independent | id, title, value, stage_id, pipeline_id, contact_name, contact_phone, company, priority, assigned_agent_id, assigned_agent_name, product_id, product_name, data_json, created_at, updated_at | No change |
| `automations` | 🟢 Independent | id, name, trigger, trigger_config, actions, is_active, instance_id, data_json, created_at, updated_at | No change |
| `chatbot_config` | 🟢 Independent | id, instance_id, enabled, greeting_message, menu_options, ai_prompt, fallback_message, data_json, created_at, updated_at | No change |
| `webhook_endpoints` | 🟢 Independent | id, name, url, events, secret, is_active, data_json, created_at, updated_at | No change |
| `webhook_logs` | 🟢 Independent | id, endpoint_id, event, payload, response_status, response_body, error, attempt, created_at | No change |
| `auth_users` | 🟢 Independent | id, email, password_hash, name, role, permissions, is_active, last_login, created_at, updated_at | No change |
| `auth_sessions` | 🟢 Independent | id, user_id, access_token, refresh_token, expires_at, created_at | No change |
| `api_keys` | 🟢 Independent | id, name, key_hash, permissions, last_used, expires_at, created_at | No change |
| `system_logs` | 🟢 Independent | id, level, message, context, created_at | No change |
| `products` | 🟢 Independent | id, title, description, price, currency, image_url, retailer_id, is_active, data_json, created_at, updated_at | No change |
| `campaigns` | 🟡 Shared | id, name, instance_id, message_template, status, scheduled_at, sent_count, failed_count, data_json, created_at, updated_at | Add: `session_state_ref` |
| `waba_phone_numbers` | 🟡 Shared | id, instance_id, phone_number_id, display_phone_number, verified_name, quality_rating, code_verification_status, data_json, created_at, updated_at | No change (Cloud API only) |
| `api_key_usages` | 🟢 Independent | id, api_key_id, endpoint, response_status, created_at | No change |

---

## 6. File System / Persistence

| Path | Classification | Purpose | Action |
|------|----------------|---------|--------|
| `sessions/{instanceId}/creds.json` | 🔴 Exclusive | Baileys Signal key store (useMultiFileAuthState) | **REWRITE** - New SessionPersistenceManager module |
| `sessions/{instanceId}/business-profile.json` | 🔴 Exclusive | Cached business profile for Baileys | **REWRITE** - Integrate into SessionPersistenceManager |
| `data/waconnect.sqlite` | 🟢 Independent | Main SQLite database | **PRESERVE** - Schema migrations only |
| `scripts/install-sqlite.mjs` | 🟢 Independent | Cross-platform SQLite installer | **PRESERVE** |

---

## 7. API Endpoints (server.ts) - Baileys-Specific

| Method | Path | Classification | Action |
|--------|------|----------------|--------|
| GET | `/api/instances` | 🟡 Shared | PRESERVE - Return enhanced instance data |
| POST | `/api/instances` | 🔴 Exclusive | REWRITE - Create Baileys instance with new architecture |
| POST | `/api/instances/meta-setup` | 🟢 Independent | PRESERVE (Cloud API) |
| POST | `/api/instances/:id/connect` | 🔴 Exclusive | REWRITE - New connection flow with state machine |
| POST | `/api/instances/:id/disconnect` | 🔴 Exclusive | REWRITE - Graceful disconnect preserving session |
| POST | `/api/instances/:id/restart` | 🔴 Exclusive | REWRITE - Full restart with cleanup |
| POST | `/api/instances/:id/unpair` | 🔴 Exclusive | REWRITE - Delete session + DB record |
| POST | `/api/instances/:id/confirm-pairing` | 🔴 Exclusive | REWRITE - Pairing code flow |
| GET | `/api/instances/:id/qr` | 🔴 Exclusive | REWRITE - QR code polling via SSE |
| POST | `/api/messages/send` | 🟡 Shared | ADAPT - Use new send pipeline with receipt tracking |
| POST | `/api/messages/send-template` | 🟢 Independent | PRESERVE (Cloud API) |
| POST | `/api/messages/send-product` | 🟡 Shared | ADAPT - New send pipeline |
| POST | `/api/messages/send-interactive` | 🟡 Shared | ADAPT - New send pipeline |
| POST | `/api/messages/send-flow` | 🟢 Independent | PRESERVE (Cloud API) |
| POST | `/api/messages/simulate-incoming` | 🔴 Exclusive | REWRITE - For testing new event processor |
| GET | `/api/conversations` | 🟢 Independent | PRESERVE |
| GET | `/api/messages/:conversationId` | 🟢 Independent | PRESERVE |
| GET | `/api/events` | 🟡 Shared | ADAPT - New event types from centralized processor |

---

## 8. Summary Statistics

| Category | File Count | Lines of Code | % of Baileys Surface |
|----------|------------|---------------|----------------------|
| 🔴 **Exclusive (REWRITE)** | 3 | ~2,500 | 65% |
| 🟡 **Shared (SEPARATE/EXTEND)** | 8 | ~4,500 | 30% |
| 🟢 **Independent (PRESERVE)** | 22 | ~5,000 | 5% |
| ⚫ **Obsolete (REMOVE)** | 0 | 0 | 0% |

**Total files analyzed:** 33  
**Total lines:** ~12,000

---

## 9. Dependency Graph (Baileys-Centric)

```
@whiskeysockets/baileys (v7.2.2)
    │
    ├── whatsapp-engine.ts (MAIN CONSUMER - 1636 lines)
    │       ├── connectBaileys() → socket lifecycle
    │       ├── sock.ev.on('connection.update') → QR, connection state
    │       ├── sock.ev.on('creds.update') → persist auth
    │       ├── sock.ev.on('messages.upsert') → inbound messages
    │       ├── sock.ev.on('messages.update') → status receipts
    │       ├── sock.ev.on('message-receipt.update') → delivery receipts
    │       ├── sendBaileysMessage() → outbound (text, media, location, etc.)
    │       ├── processAutomations() → trigger rules
    │       ├── processChatbot() → menu + AI
    │       └── dispatchWebhooks() → HMAC signed callbacks
    │
    ├── InstancesView.tsx (UI consumer)
    │       ├── QR Code display via SSE
    │       ├── Status badge mapping
    │       └── Test message send
    │
    ├── server.ts (API endpoints)
    │       ├── POST /instances/:id/connect
    │       ├── POST /instances/:id/disconnect
    │       ├── POST /instances/:id/restart
    │       └── POST /instances/:id/unpair
    │
    └── types/index.ts (Type definitions)
            ├── WhatsAppInstance.provider = 'baileys'
            ├── InstanceStatus (disconnected/connecting/authenticating/qrcode/connected/reconnecting/restoring/error)
            └── ChatMessage (with baileys-specific fields)
```

---

## 10. Action Plan per Classification

### 🔴 REWRITE (3 files - New Architecture Modules)

1. **`src/server/whatsapp-engine.ts`** → Split into 12 modules:
   - `BaileysSessionManager` - Socket lifecycle, connectionAttemptId dedup
   - `ConnectionStateMachine` - Formal 10-state machine with valid transitions
   - `AuthPersistenceManager` - Signal keys, creds.json, atomic writes
   - `MessageSendPipeline` - Queue, retry, receipt correlation (msgKey↔messageId)
   - `EventProcessor` - Centralized sock.ev.process(), typed handlers
   - `ReconnectionManager` - Exponential backoff + jitter, max retries
   - `MediaHandler` - Download/upload, mime validation, size limits
   - `AutomationEngine` - Rule evaluation (decoupled from socket)
   - `ChatbotEngine` - Menu + AI (decoupled)
   - `WebhookDispatcher` - HMAC, retry, dead-letter
   - `InstanceRegistry` - Multi-instance orchestration
   - `WhatsAppEngineFacade` - Public API implementing IWhatsAppProvider

2. **`src/components/InstancesView.tsx`** → New component using:
   - New state machine events (ConnectionStateChangeEvent)
   - New API contracts (/api/instances/:id/connection-state)
   - Real-time QR updates via typed SSE events

3. **`sessions/{instanceId}/creds.json` handling** → New `AuthPersistenceManager` module

### 🟡 SEPARATE/EXTEND (8 files)

1. **`src/server/db.ts`** - Add new tables/columns, new CRUD methods for delivery tracking
2. **`src/server/sqlite-bootstrap.ts`** - Extend schema (additive only)
3. **`src/types/index.ts`** - Add new interfaces (SessionState, MessageDeliveryState, ReconnectionConfig, ProviderCapability, ConnectionStateEvent, etc.)
4. **`src/services/api.ts`** - Add new method signatures
5. **`server.ts`** - Extract Baileys endpoints to `src/server/routes/baileys.ts`, preserve others
6. **`src/components/ChatView.tsx`** - Update status indicators for new delivery states
7. **`src/components/AutomationsView.tsx`** - Update trigger/action enums if changed
8. **`src/App.tsx`** - Update SSE event handling for new event types

### 🟢 PRESERVE (22 files) - No changes needed

---

## 11. Migration Strategy

| Phase | Tasks | Validation |
|-------|-------|------------|
| **1. Branch & Inventory** | Create `rebuild/baileys-from-scratch`, complete this document | ✅ This document |
| **2. Schema & Types** | Extend sqlite-bootstrap.ts, types/index.ts with new tables/interfaces | TypeScript compiles, migrations run |
| **3. Core Modules** | Implement 12 new modules in `src/server/baileys/` | Unit tests pass |
| **4. Persistence** | Implement AuthPersistenceManager with atomic writes | Creds survive restart |
| **5. State Machine** | Implement ConnectionStateMachine with all 10 states | State transition tests |
| **6. Send Pipeline** | Implement MessageSendPipeline with receipt correlation | Delivery status tracking works |
| **7. Event Processor** | Centralized sock.ev.process() with typed handlers | All events processed |
| **8. Reconnection** | Exponential backoff + jitter manager | Survives network flaps |
| **9. API Layer** | New routes, preserve external contracts | All endpoints respond |
| **10. Frontend** | Update InstancesView, ChatView, App.tsx for new events | UI reflects real state |
| **11. Integration Tests** | Full flow: create instance → QR → connect → send → receive | 2 real WhatsApp numbers |
| **12. Homologation** | 48h soak test, media, groups, reconnection | Zero data loss |

---

## 12. Risk Mitigation

| Risk | Mitigation |
|------|------------|
| Breaking existing Cloud API endpoints | Cloud API endpoints untouched in server.ts, only Baileys routes extracted |
| Losing session data during migration | AuthPersistenceManager writes atomically, backs up before overwrite |
| Frontend breaks due to SSE changes | New event types additive, old `connected` event preserved for compat |
| Database migration failures | sqlite-bootstrap.ts handles column additions gracefully (ALTER TABLE) |
| Baileys version incompatibility | Lock @whiskeysockets/baileys@7.2.2, test upgrade separately |

---

## 13. Acceptance Criteria (from prompt)

- [ ] Zero reuse of old whatsapp-engine.ts implementation lines
- [ ] Non-Baileys functionality 100% preserved (Cloud API, CRM, Chat, Kanban, Catalog, Campaigns, Automations, Chatbot, Webhooks, Auth)
- [ ] New architecture: 12 modules with single responsibility
- [ ] Formal state machine: 10 states, valid transitions only
- [ ] Persistence: Atomic creds writes, survive process crash
- [ ] Message delivery: pending→sent→delivered→read tracked with baileysMsgKey
- [ ] Reconnection: Exponential backoff (1s, 2s, 4s, 8s, 16s, 30s max) + jitter ±25%
- [ ] API contracts: External compatibility maintained
- [ ] Tests: Unit + integration + 2-number homologation
- [ ] Documentation: Architecture decision record (this file + new ADRs)