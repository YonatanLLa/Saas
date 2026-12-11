# Plan de Arquitectura e Implementación — Enterprise Multi-Tenant ERP SaaS

Backend SaaS multi-tenant para un **ERP empresarial** construido sobre **Node.js 24 LTS**, **TypeScript estricto** y **MongoDB 8 (Replica Set)**, estructurado como un **Monolito Modular con Arquitectura Hexagonal (Ports & Adapters)**. El diseño prioriza el aislamiento estricto de datos por tenant, consistencia transaccional ACID para operaciones financieras/inventario y desacoplamiento modular para escalar o extraer servicios sin reescribir el dominio.

> [!NOTE]
> **Entorno verificado:** Node.js `v24.13.1` LTS disponible en el entorno local. El workspace se encuentra limpio y listo para inicializar desde Fase 0.

---

## Resumen Ejecutivo (Quick Path)

1. **Arquitectura:** Monolito Modular con Bounded Contexts independientes; cada módulo aplica Arquitectura Hexagonal (`domain` → `application` → `infrastructure`) y expone únicamente contratos públicos (`public/`).
2. **Persistencia MongoDB Enterprise:** MongoDB 8 en modo **Replica Set** (habilita transacciones multi-documento ACID), acceso mediante **driver oficial `mongodb`** encapsulado en adaptadores `TenantScopedCollection`, validación por `$jsonSchema` e índices compuestos prefijados por `tenantId`.
3. **Núcleo ERP por fases:** Construcción incremental en 6 fases — desde fundación técnica y aislamiento multi-tenant (Fases 0–1) hasta maestros, inventario tipo Kardex, ventas/compras y facturación/contabilidad (Fases 2–6).
4. **Siguiente paso:** Revisar las [Decisiones Abiertas](#decisiones-abiertas-para-confirmar) y confirmar para iniciar la **Fase 0**.

---

## 1. Stack Tecnológico Propuesto

| Capa | Tecnología recomendada | Por qué esta elección | Alternativa considerada |
| :--- | :--- | :--- | :--- |
| **Runtime** | Node.js 24 LTS (ESM nativo) | LTS vigente, `AsyncLocalStorage`, `crypto`, rendimiento V8 y soporte moderno de TS. | — |
| **Lenguaje** | TypeScript 5.8+ (`strict: true`) | Tipado estricto (`noUncheckedIndexedAccess`, `verbatimModuleSyntax`). | — |
| **HTTP / API** | Fastify v5 + OpenAPI (Swagger/Scalar) | Bajo overhead, plugins encapsulados, logging nativo con Pino, cero acoplamiento al dominio. | NestJS (sobre Fastify) / Express v5 |
| **Validación** | Zod | Validación de DTOs en fronteras HTTP, config de entorno y payloads de eventos. | TypeBox |
| **Base de datos** | MongoDB 8 (Replica Set) | Documentos ricos para agregados ERP (órdenes, facturas, asientos), transacciones ACID, `Decimal128`, índices compuestos y Change Streams. | — |
| **Acceso a datos** | Driver oficial `mongodb` + `TenantScopedCollection` | Sin magia de Active Record, control explícito de `ClientSession` para transacciones ACID, máximo rendimiento y 100% compatible con Hexagonal. | Mongoose (encapsulado en `infrastructure/`) |
| **Migraciones & Esquemas** | Runner de migraciones TS + `$jsonSchema` | Versionado de índices, validadores `$jsonSchema` y migraciones de datos idempotentes. | `migrate-mongo` |
| **Colas & Cache** | Redis + BullMQ | Jobs asíncronos (reportes, emails, webhooks), rate limiting por tenant, locks distribuidos. | Agenda |
| **Auth & Crypto** | JWT (access + refresh rotativo) + Argon2id | Sesiones revocables, soporte multi-organización y API Keys B2B con scopes. | OIDC externo |
| **Observabilidad** | Pino + OpenTelemetry | Logs JSON correlacionados (`requestId`, `tenantId`, `userId`) + trazas y métricas estándar. | — |
| **Testing** | Vitest + Testcontainers (MongoDB RS + Redis) | Unit tests puros sin I/O + tests de integración con MongoDB Replica Set real (transacciones, índices y aislamiento). | `node:test` |
| **Calidad & Arquitectura** | Biome + `dependency-cruiser` | Lint/format ultrarrápido y bloqueo automático en CI de fugas hexagonales o acceso directo al driver MongoDB. | ESLint + Prettier |

---

## 2. Arquitectura: Monolito Modular + Hexagonal

### Principios de frontera

- **Regla de dependencia (Hexagonal):** `infrastructure` depende de `application`, y `application` depende de `domain`. El `domain` **no importa** Fastify, `mongodb`, BSON, Zod ni librerías de infraestructura.
- **Aislamiento entre módulos:** Un módulo **nunca** consulta las colecciones de MongoDB ni importa archivos de `domain/` o `infrastructure/` de otro módulo.
- **Comunicación inter-módulos:**
  - **Síncrona (lecturas/validaciones ligeras):** a través de `modules/<nombre>/public/` (fachada de aplicación y DTOs de contrato).
  - **Asíncrona (reacciones de negocio):** mediante **Domain Events + Transactional Outbox** (escrito en la misma transacción MongoDB del agregado).
- **Verificación mecánica:** `dependency-cruiser` bloquea en CI cualquier importación que viole la arquitectura hexagonal, cruce fronteras internas entre módulos o importe `mongodb` fuera de `shared/infrastructure/database/`.

```mermaid
flowchart LR
    subgraph Inbound["Adaptadores de Entrada (Infrastructure)"]
        HTTP["REST API (Fastify)"]
        WRK["Workers / Outbox Relay (BullMQ)"]
        CLI["CLI / Seeds / Migrations"]
    end

    subgraph Module["Módulo ERP (Bounded Context)"]
        APP["Application (Use Cases / Command & Query Handlers)"]
        DOM["Domain (Entities, Value Objects, Aggregates, Events)"]
        PORTS["Ports (Repository & Gateway Interfaces)"]
        PUB["Public Contract (Facade & Integration Events)"]
    end

    subgraph Outbound["Adaptadores de Salida (Infrastructure)"]
        MDB["MongoDB 8 + TenantScopedCollection"]
        EVT["Event Bus / outbox_events"]
        EXT["Servicios Externos (Email, Fiscal, Webhooks)"]
    end

    HTTP --> APP
    WRK --> APP
    CLI --> APP
    APP --> DOM
    APP --> PORTS
    PUB --> APP
    MDB -. implementa .-> PORTS
    EVT -. implementa .-> PORTS
    EXT -. implementa .-> PORTS
```

---

## 3. Estrategia Multi-Tenant en MongoDB (Defensa en Profundidad)

> [!IMPORTANT]
> A diferencia de PostgreSQL, **MongoDB no tiene Row-Level Security (RLS) nativo a nivel de fila**. Por ello, el aislamiento multi-tenant se garantiza mecánicamente en la capa de acceso a datos + reglas de arquitectura en CI + validación de esquema en base de datos, con ruta limpia a base de datos dedicada para tenants Enterprise.

| Capa | Mecanismo | Garantía |
| :--- | :--- | :--- |
| **1. Resolución y Contexto** | Middleware HTTP extrae tenant (JWT firmado / subdominio / API Key), verifica membresía activa y lo almacena en `AsyncLocalStorage` (`TenantContext`). | Ningún caso de uso tenant-scoped ejecuta sin contexto verificado. |
| **2. `TenantScopedCollection` + Lint Guardrail** | Ningún repositorio usa `db.collection()` directamente (`dependency-cruiser` prohíbe importar `mongodb` en módulos). Toda operación pasa por `TenantScopedCollection`, que inyecta automáticamente `{ tenantId }` en `find`, `findOne`, `update*`, `delete*`, `insert*` y exige `$match: { tenantId }` al inicio de todo `aggregate`. | Elimina el riesgo humano de olvidar filtrar por `tenantId` en cualquier repositorio o pipeline de agregación. |
| **3. `$jsonSchema` + Índices compuestos** | Toda colección tenant-scoped exige `tenantId` (string/UUID) mediante MongoDB `$jsonSchema` validator y define índices compuestos comenzando siempre por `{ tenantId: 1, ... }` (ej. `{ tenantId: 1, sku: 1 }` único). | Integridad estructural en DB y queries siempre indexadas por tenant (evita collection scans globales). |
| **4. Ruta Enterprise (DB dedicada opcional)** | El puerto `DatabaseResolver` permite rutear un tenant específico a su propia base de datos lógica (`erp_tenant_<id>`) o clúster dedicado en MongoDB Atlas sin modificar casos de uso ni repositorios. | Cumplimiento normativo (aislamiento físico) para cuentas Enterprise grandes. |

```mermaid
sequenceDiagram
    participant Client as Cliente API
    participant Guard as Auth + Tenant Middleware
    participant ALS as TenantContext (AsyncLocalStorage)
    participant UC as Use Case (Application)
    participant UoW as MongoUnitOfWork (ClientSession)
    participant TSC as TenantScopedCollection
    participant MDB as MongoDB 8 (Replica Set)

    Client->>Guard: Request (Bearer JWT / API Key)
    Guard->>Guard: Valida firma, membresía y permiso RBAC
    Guard->>ALS: run({ tenantId, userId, requestId })
    ALS->>UC: Ejecuta caso de uso
    UC->>UoW: withTransaction(session)
    UoW->>TSC: Operación de repositorio (con session)
    TSC->>TSC: Lee tenantId de ALS e inyecta filtro { tenantId }
    TSC->>MDB: Write Agregado + Insert outbox_events (misma sesión ACID)
    MDB-->>UoW: Commit atómico
    UC-->>Client: Respuesta tipada
```

### Decisiones transversales críticas para ERP en MongoDB

- **Transacciones ACID obligatorias (Replica Set):** Todo entorno (incluido `docker-compose.yml` local y Testcontainers) ejecuta MongoDB 8 como Replica Set (`rs0`) para garantizar transacciones multi-documento ACID entre agregados y `outbox_events`.
- **Precisión monetaria:** El dominio usa el Value Object `Money` con aritmética exacta (`bigint` en escala fija 10⁴ + moneda ISO 4217). En MongoDB se persiste como **`BSON.Decimal128`** (compatible con agregaciones `$sum` / `$multiply` sin pérdida de precisión) con `$jsonSchema` prohibiendo `double`.
- **Identificadores:** **UUIDv7** como `_id` (string ordenado cronológicamente, mejora localidad de índices B-Tree y evita acoplar el dominio al tipo `ObjectId` de MongoDB).
- **Modelado documental pragmático (Embeber vs Referenciar):**
  - **Embeber** sub-entidades acotadas del mismo agregado: líneas en `sales_orders`, líneas y snapshot fiscal congelado en `invoices`, líneas Debe/Haber en `journal_entries` (garantiza atomicidad natural de la partida doble), direcciones/contactos en `parties`.
  - **Referenciar** colecciones de crecimiento ilimitado o consulta independiente: `stock_movements` (Kardex append-only) separado de `stock_balances` (proyección por almacén/producto), `audit_entries` y `outbox_events`.
- **Inmutabilidad financiera y de stock:** Facturas emitidas, asientos contables y movimientos de Kardex **nunca se editan ni borran**; se corrigen mediante contra-asientos, notas de crédito o movimientos compensatorios.
- **Concurrencia y Secuencias Fiscales:**
  - **Bloqueo optimista (`version`):** `updateOne({ tenantId, _id, version }, { $set: ..., $inc: { version: 1 } })` — si `matchedCount === 0` se lanza `ConcurrencyError`.
  - **Numeración fiscal correlativa sin saltos:** colección `invoice_sequences` actualizada con `findOneAndUpdate({ tenantId, series }, { $inc: { lastNumber: 1 } }, { session, returnDocument: 'after', upsert: true })` dentro de la transacción de emisión.
- **Idempotencia:** Cabecera `Idempotency-Key` respaldada por colección `idempotency_keys` (índice único `{ tenantId: 1, key: 1 }` + índice TTL para expiración automática).

---

## 4. Mapa de Módulos (Bounded Contexts)

### Módulos de Plataforma (Core SaaS)

| Módulo | Responsabilidad principal | Colecciones MongoDB (propiedad exclusiva) |
| :--- | :--- | :--- |
| `shared` | Shared Kernel puro + infraestructura transversal. | `outbox_events`, `idempotency_keys` |
| `tenancy` | Ciclo de vida de organizaciones SaaS, planes y configuración. | `tenants` |
| `iam` | Identidad, membresías multi-tenant, RBAC y API Keys. | `users`, `memberships`, `roles`, `refresh_tokens`, `api_keys` |
| `audit` | Trazabilidad inmutable append-only de cambios críticos. | `audit_entries` |

### Módulos de Negocio ERP

| Módulo | Responsabilidad principal | Colecciones MongoDB (propiedad exclusiva) |
| :--- | :--- | :--- |
| `catalog` | Maestro de productos, servicios, impuestos y precios. | `products`, `categories`, `tax_rates`, `price_lists` |
| `parties` | Maestro unificado de terceros (clientes y proveedores). | `parties` (con direcciones, contactos y perfil fiscal embebidos) |
| `inventory` | Control de stock multi-almacén basado en Kardex inmutable. | `warehouses`, `stock_movements`, `stock_balances`, `stock_reservations` |
| `sales` | Ciclo comercial de ventas (cotización a orden confirmada). | `sales_quotes`, `sales_orders` (con líneas embebidas) |
| `purchasing` | Ciclo de aprovisionamiento (compras y recepciones). | `purchase_orders`, `goods_receipts` |
| `billing` | Facturación, secuencias fiscales, cobros y notas de crédito. | `invoices`, `invoice_sequences`, `credit_notes`, `payments` |
| `ledger` | Contabilidad general de partida doble (Fase avanzada). | `accounts`, `journal_entries` (con líneas Debe/Haber embebidas) |

### Flujo de eventos entre módulos (Ejemplo: Orden de Venta)

```mermaid
flowchart LR
    SO["sales: SalesOrderConfirmed"] -->|"outbox_events"| INV["inventory: Reserva stock"]
    SO -->|"outbox_events"| BIL["billing: Crea borrador de factura"]
    SO -->|"outbox_events"| AUD["audit: Registra evento inmutable"]
    BIL_ISS["billing: InvoiceIssued"] -->|"outbox_events"| LED["ledger: Genera asiento contable"]
```

---

## 5. Estructura de Proyecto

```text
.
├── docker-compose.yml              # MongoDB 8 (Replica Set rs0), Redis 7, Mailpit
├── dependency-cruiser.config.mjs   # Reglas de fronteras hexagonales, modulares y driver MongoDB
├── biome.json                      # Linter + formatter
├── tsconfig.json                   # TypeScript estricto (Node 24 ESM)
├── package.json
├── src/
│   ├── main.ts                     # Bootstrap, graceful shutdown (SIGTERM/SIGINT)
│   ├── composition/                # Composition Root (wiring de DI por módulo)
│   │   ├── container.ts
│   │   └── server.ts               # Registro de plugins HTTP, OpenAPI, error handler
│   ├── config/
│   │   └── env.ts                  # Validación estricta de variables de entorno (Zod)
│   ├── shared/                     # Shared Kernel puro + infraestructura transversal
│   │   ├── domain/                 # Entity, ValueObject, Money, Result, DomainEvent, Errors
│   │   ├── application/            # UnitOfWork port, EventBus port, TenantContext port, Pagination
│   │   └── infrastructure/
│   │       ├── database/           # MongoClient, MongoUnitOfWork, TenantScopedCollection, Decimal128 mappers
│   │       ├── outbox/             # Outbox repository + Relay worker (BullMQ)
│   │       ├── observability/      # Logger Pino + OpenTelemetry
│   │       └── migrations/         # Runner de migraciones (índices + $jsonSchema)
│   └── modules/
│       ├── tenancy/
│       ├── iam/
│       ├── audit/
│       ├── catalog/
│       ├── parties/
│       ├── inventory/
│       ├── sales/
│       ├── purchasing/
│       ├── billing/
│       └── ledger/
│           ├── domain/             # Entidades, VOs, eventos, interfaces de puertos
│           ├── application/        # Commands, Queries, Use Cases, Event Handlers
│           ├── infrastructure/     # HTTP routes/schemas, Mongo repos, BSON mappers, workers
│           └── public/             # Contratos públicos expuestos a otros módulos
├── migrations/                     # Migraciones versionadas (índices compuestos + $jsonSchema)
└── tests/
    ├── unit/                       # Dominio y casos de uso con repositorios in-memory
    ├── integration/                # MongoDB Replica Set + Redis reales (Testcontainers) + tests multi-tenant
    └── e2e/                        # Flujos completos HTTP
```

---

## 6. Plan de Implementación por Fases

### Fase 0 — Fundación, Tooling y Guardrails Arquitectónicos
**Objetivo:** Tener el esqueleto ejecutable, testeable y con reglas automáticas de arquitectura desde el primer commit.

- [ ] Inicializar proyecto Node.js 24 LTS + TypeScript estricto (ESM) y scripts estándar (`dev`, `build`, `typecheck`, `lint`, `test`, `arch:check`, `db:migrate`).
- [ ] Configurar `docker-compose.yml` con **MongoDB 8 en modo Replica Set (`rs0`)** + script de inicialización automático y **Redis 7**.
- [ ] Configurar servidor HTTP + OpenAPI (`/docs`), Pino logger, validación de entorno con Zod y endpoints `/health/live` y `/health/ready` (verificando conectividad y estado del Replica Set).
- [ ] Implementar `shared/domain` (`Result`, `AppError`, `Money`, `UuidV7`, `Clock`, `DomainEvent`) y `shared/infrastructure/database` (`MongoClient`, `MongoUnitOfWork` con `ClientSession`, `TenantScopedCollection`, mappers `Money ↔ Decimal128`).
- [ ] Configurar runner de migraciones (índices compuestos + validadores `$jsonSchema`), Vitest, Testcontainers (`@testcontainers/mongodb`) y `dependency-cruiser` (bloqueando imports directos de `mongodb` fuera de `shared/infrastructure/database/` y validando fronteras hexagonales).

### Fase 1 — Multi-Tenancy, IAM (RBAC) y Auditoría
**Objetivo:** Seguridad, aislamiento demostrable entre tenants y trazabilidad base lista para cualquier módulo ERP.

- [ ] Módulo `tenancy`: onboarding de tenant, configuración base (moneda, zona horaria), planes y límites.
- [ ] Módulo `iam`: registro/login con Argon2id, JWT + refresh token rotativo (TTL index en `refresh_tokens`), membresías multi-tenant, roles/permisos RBAC (`sales:order:create`, `inventory:stock:adjust`, etc.) y API Keys B2B.
- [ ] Módulo `audit`: colección append-only `audit_entries` con consulta paginada por entidad/actor/fecha.
- [ ] **Verificación crítica (Suite de Aislamiento):** Tests de integración con Tenant A y Tenant B verificando que `TenantScopedCollection` rechaza operaciones sin `TenantContext`, impide lecturas/escrituras/agregaciones cross-tenant y que `$jsonSchema` rechaza documentos sin `tenantId`.

### Fase 2 — Maestros ERP (`catalog` y `parties`)
**Objetivo:** Datos maestros reutilizables por todo el ERP, con paginación por cursor y contratos OpenAPI completos.

- [ ] Módulo `catalog`: productos/servicios, índices únicos `{ tenantId: 1, sku: 1 }`, categorías, unidades de medida, tasas de impuestos y listas de precios.
- [ ] Módulo `parties`: clientes y proveedores con direcciones, contactos y perfiles fiscales embebidos.
- [ ] Estandarización de API: envelope de errores RFC 9457 (`application/problem+json`), paginación cursor-based (aprovechando `_id` UUIDv7), filtros y búsqueda indexada.

### Fase 3 — Inventario basado en Ledger (`inventory`) + Transactional Outbox
**Objetivo:** Control exacto de stock multi-almacén y bus de eventos transaccional entre módulos.

- [ ] Implementar infraestructura de **Transactional Outbox** (`outbox_events` escrita en la misma `ClientSession` que la mutación de negocio + worker relay idempotente con reintentos, backoff y DLQ).
- [ ] Módulo `inventory`: almacenes, Kardex inmutable (`stock_movements`), proyección `stock_balances` y reservas con bloqueo optimista (`version`) dentro de transacciones ACID para impedir stock negativo bajo concurrencia.
- [ ] Tests de concurrencia: múltiples reservas simultáneas del último stock disponible sobre MongoDB Replica Set real (solo una gana, resto recibe `ConcurrencyError` o error de dominio controlado).

### Fase 4 — Ciclo Comercial (`sales` y `purchasing`)
**Objetivo:** Flujos operativos core del ERP conectados al inventario de forma desacoplada.

- [ ] Infraestructura de **Idempotencia** (`Idempotency-Key` en colección `idempotency_keys` con índice único `{ tenantId: 1, key: 1 }` y TTL automático).
- [ ] Módulo `sales`: cotizaciones, conversión a órdenes de venta con líneas y cálculos monetarios exactos embebidos, máquina de estados y reserva/despacho de inventario vía eventos.
- [ ] Módulo `purchasing`: órdenes de compra, aprobación por permisos RBAC y recepción parcial/total de mercancía generando entradas atómicas en `inventory`.

### Fase 5 — Facturación y Contabilidad Base (`billing` y `ledger`)
**Objetivo:** Integridad financiera, numeración fiscal segura y partida doble.

- [ ] Módulo `billing`: `invoice_sequences` atómicas (`findOneAndUpdate` dentro de la transacción de emisión), facturas con snapshot fiscal inmutable embebido, pagos parciales/totales, cuentas por cobrar y notas de crédito.
- [ ] Puerto `FiscalProviderPort` preparado para adaptadores futuros de facturación electrónica por país.
- [ ] Módulo `ledger`: plan de cuentas (`accounts`) y `journal_entries` con líneas embebidas validando `Debe === Haber` en el agregado, generados automáticamente desde eventos de facturación y pagos.

### Fase 6 — Hardening Enterprise y Observabilidad
**Objetivo:** Preparación para producción y operación multi-tenant real.

- [ ] Rate limiting por tenant/plan en Redis + quotas de uso (usuarios, API calls, almacenes).
- [ ] Sistema de webhooks salientes por tenant con firma HMAC-SHA256, reintentos exponenciales y bitácora de entregas.
- [ ] Exportaciones asíncronas en BullMQ (streaming de cursor MongoDB → CSV/reportes financieros/Kardex sin saturar memoria).
- [ ] Instrumentación OpenTelemetry (HTTP, driver MongoDB, BullMQ), opción de Change Streams para baja latencia en Outbox y runbook de operación/backups.

---

## 7. Fuera de Alcance Inicial (Out of Scope)

Para mantener foco y evitar sobreingeniería prematura, quedan explícitamente fuera del alcance inicial:

- **Frontend / Backoffice UI:** este repositorio cubre únicamente la API backend, contratos OpenAPI y workers.
- **Facturación electrónica local específica por país** (CFDI, DIAN, AFIP, SII, Verifactu): se define únicamente el puerto hexagonal (`FiscalProviderPort`) y un adaptador mock/sandbox.
- **Nómina (HR/Payroll) y Manufactura (MRP):** módulos futuros que podrán incorporarse en `src/modules/` sin modificar el núcleo.
- **Sharding horizontal de MongoDB:** todos los índices compuestos inician con `tenantId`, dejando el modelo preparado para shard key por `tenantId` si algún día se requiere, sin añadir esa complejidad operativa en el MVP.

---

## 8. Criterios de Aceptación Globales

- [ ] Ningún archivo dentro de `modules/*/domain/**` importa librerías de infraestructura o módulos externos (`dependency-cruiser` en verde).
- [ ] Ningún módulo importa el driver `mongodb` directamente; todo acceso a colecciones pasa por `TenantScopedCollection` o puertos definidos en `shared/`.
- [ ] Ningún módulo accede a colecciones o internals (`domain/`, `infrastructure/`) de otro módulo; toda interacción pasa por `public/` o eventos de dominio.
- [ ] Todas las colecciones tenant-scoped tienen validador `$jsonSchema` exigiendo `tenantId` e índices compuestos iniciando por `tenantId`, verificados por tests de integración.
- [ ] Cero uso de `number`/`Double` para cálculos o almacenamiento monetario (`Money` + `Decimal128`).
- [ ] Cobertura de tests unitarios de dominio + tests de integración con MongoDB Replica Set real (Testcontainers) en verde en cada fase.

---

## Decisiones Confirmadas

| # | Decisión | Elección confirmada |
| :-: | :--- | :--- |
| 1 | **Runtime** | `Node.js 24 LTS` (`v24.13.1`) |
| 2 | **Framework HTTP** | `Fastify v5` + OpenAPI + Zod |
| 3 | **Base de datos y cliente** | `MongoDB 8 (Replica Set)` + driver oficial `mongodb` + `TenantScopedCollection` |
| 4 | **Gestor de paquetes** | `Bun` (`1.3.14`) |
| 5 | **Infraestructura Paso 0** | Solo MongoDB 8 Replica Set (Redis / BullMQ diferido a Paso 3/6) |
| 6 | **Nombre del proyecto** | `erp-saas-backend` |
