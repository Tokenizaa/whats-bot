# WA Connect

Plataforma SaaS profissional para conectar, administrar e operar múltiplas contas WhatsApp com **Baileys (`@whiskeysockets/baileys`)**, comunicação em tempo real via **WebSockets**, armazenamento relacional **SQLite** e controle de acesso baseado em papéis (**RBAC**).

> Projeto construído integralmente em arquitetura **greenfield** com domínios independentes e contratos explícitos.

---

## Decisões Arquiteturais

### Stack Escolhida
- **Backend & Tempo Real**: Node.js `>=22.13`, TypeScript, Express `4.21` e `ws` (`WebSocketServer`) compartilhando a mesma porta HTTP (`PORT`, padrão `3000`) para compatibilidade com proxies reversos e conexões persistentes.
- **Motor WhatsApp**: `@whiskeysockets/baileys` (`^7.2.2`) com `useSqliteAuthState` isolado por instância, `sock.ev.process()` em lote, `makeCacheableSignalKeyStore` e resolução PN/LID/JID. Não há uso de Meta Cloud API.
- **Banco de Dados Relacional**: SQLite via `better-sqlite3` em modo `WAL`, com `foreign_keys = ON`, consultas parametrizadas, snapshots consistentes pela SQLite Online Backup API e verificação SHA-256.
- **Frontend**: React `19`, TypeScript, Tailwind CSS `v4` (`@tailwindcss/vite`), tema duplo (**Claro / Escuro**), estética minimalista inspirada em Linear/Stripe e zero simulação de estados.
- **Testes Automatizados**: `tsx --test` (`node:test`) cobrindo identidade, RBAC, ciclo de vida do motor Baileys, máquina de estados de entrega, mídia, WebSockets, backups e redação de segredos.

### Infraestrutura Compatível com Conexões Persistentes
Conexões WebSocket persistentes do WhatsApp via Baileys não são compatíveis com funções *serverless* efêmeras. Por isso, o projeto entrega `Dockerfile`, `docker-compose.yml` e `render.yaml` configurados para container/VM persistente com volume montado em `WACONNECT_DATA_DIR` (`/var/data/waconnect`), preservando:
- `waconnect.sqlite` (banco relacional principal)
- `auth/<instanceId>/auth.sqlite` (credenciais Signal/WhatsApp isoladas por instância)
- `media/<instanceId>/...` (anexos persistidos em disco)
- `backups/*.sqlite` (snapshots de backup)

---

## Domínios Independentes

| Domínio | Responsabilidade | Módulos principais |
| :--- | :--- | :--- |
| **Identidade e Acesso** | Usuários, hash `scrypt` com salt aleatório, sessões revogáveis (token em SHA-256), RBAC (`admin`, `operator`, `viewer`) e isolamento por instância | `src/server/domains/identity/` |
| **Instâncias & Motor Baileys** | CRUD, pareamento QR Code, trava single-flight por instância, cerca de `attemptId` contra sockets antigos, backoff exponencial e recuperação no startup | `src/server/domains/instances/` |
| **Mensagens & Mídia** | Envio, recebimento, histórico, máquina de estados (`queued -> sending -> sent -> delivered -> read` / `failed`), trilha auditável e storage em disco | `src/server/domains/messages/` |
| **Contatos** | Cadastro, busca, notas e correlação unificada de `PN`, `LID` e `canonicalJid` | `src/server/domains/contacts/` |
| **Operação** | Logs estruturados com redação automática de segredos, trilha de auditoria, health check, métricas reais, exportação CSV e backups | `src/server/domains/operations/` |

---

## Máquina de Estados de Mensagens

As transições de entrega são estritamente auditadas na tabela `message_state_transitions`:
- `queued` → `sending` → `sent` (aceitação do provedor via `sendMessage()` retornando `providerMessageId`)
- `sent` → `delivered` (somente após evento real `messages.update` com status `3` ou `message-receipt.update` com `receiptTimestamp`)
- `delivered` → `read` (somente após evento real de leitura/reprodução `status 4/5` ou `readTimestamp`/`playedTimestamp`)
- Qualquer estado não terminal → `failed` (com registro de `failureReason`)

Transições regressivas ou duplicadas são descartadas; recibos precoces que cheguem antes do fim da gravação inicial são mantidos em buffer de curta duração e aplicados em ordem ao confirmar o envio.

---

## Modelo de Dados (SQLite)

- `users`: contas de acesso e papel RBAC (`admin`, `operator`, `viewer`).
- `user_sessions`: sessões ativas armazenadas pelo hash SHA-256 do token Bearer.
- `instances`: cadastro, estado operacional, telefone/JID/LID, QR temporário e contadores de reconexão.
- `instance_user_access`: concessões granulares (`read`, `send`, `manage`) por usuário e instância.
- `contacts`: contatos normalizados com `canonical_jid`, `pn_jid` e `lid_jid`.
- `conversations`: conversas vinculadas a instância + contato.
- `messages`: mensagens com `provider_message_id`, direção, tipo, mídia e estado.
- `message_state_transitions`: evidência completa de cada transição (`internal_message_id`, `provider_message_id`, `instance_id`, `recipient`, `timestamp`, `event_received`, `previous_state`, `new_state`, `failure_reason`).
- `media_files`: metadados e SHA-256 dos arquivos salvos no disco.
- `system_logs`, `audit_logs`, `backups`: observabilidade e recuperação operacional.

---

## Principais Endpoints REST e WebSocket

- **Autenticação**: `GET /api/auth/setup-status`, `POST /api/auth/setup-admin`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Usuários (Admin)**: `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id`
- **Instâncias**: `GET /api/instances`, `POST /api/instances`, `POST /api/instances/:id/connect`, `POST /api/instances/:id/disconnect`, `DELETE /api/instances/:id`, `GET/POST/DELETE /api/instances/:id/access`
- **Conversas e Mensagens**: `GET/POST /api/conversations`, `POST /api/conversations/:id/read`, `GET /api/conversations/:id/messages`, `POST /api/messages/send`, `GET /api/messages/:id/transitions`
- **Mídia**: `POST /api/media/upload`, `GET /api/media/:id`
- **Contatos**: `GET/POST /api/contacts`, `PATCH /api/contacts/:id`
- **Operação**: `GET /api/health`, `GET /api/operations/metrics`, `GET /api/operations/logs`, `GET /api/operations/audit`, `GET /api/operations/reports/csv`, `GET/POST /api/operations/backups`, `POST /api/operations/backups/:id/verify`, `GET /api/operations/backups/:id/download`
- **WebSocket (`/ws`)**: autenticação no primeiro frame (`{ "type": "auth", "token": "..." }`) e eventos em tempo real (`instance.updated`, `instance.deleted`, `conversation.updated`, `message.created`, `message.updated`, `message.transition`, `contact.updated`, `log.created`).

---

## Execução Local e Docker

### Desenvolvimento Local
```bash
npm install
cp .env.example .env
npm run dev
```
Acesse `http://localhost:3000`. No primeiro acesso, a interface exibirá o formulário de criação do administrador inicial.

### Testes, Lint e Build
```bash
npm test
npm run lint
npm run build
```

### Docker Compose (Produção com Volume Persistente)
```bash
docker compose up -d --build
```

### Publicação em Novo Repositório GitHub (`wa-connect`)
```bash
git init
git add .
git commit -m "feat: initial greenfield WA Connect platform"
git branch -M main
git remote add origin https://github.com/<seu-usuario>/wa-connect.git
git push -u origin main
```
