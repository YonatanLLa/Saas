# Guía de Arquitectura Hexagonal — Enterprise Multi-Tenant ERP SaaS

Blueprint normativo de **Arquitectura Hexagonal (Ports & Adapters) + Monolito Modular** diseñado a partir de la lógica de negocio definida en [PLAN.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/PLAN.md) y las 34 historias de usuario (`HU-00A` a `HU-32`) de [REQUERIMIENTOS_E_HISTORIAS.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/REQUERIMIENTOS_E_HISTORIAS.md).

> [!IMPORTANT]
> **Propósito de este documento:** Definir exactamente **dónde va cada pieza de código**, cómo se comunican los 10 módulos del ERP sin acoplarse, y cómo traducir cualquier historia de usuario (`HU-XX`) en código limpio, verificable por CI y preparado para crecer o extraerse a microservicios sin reescribir el dominio.

---

## 1. Las 4 Leyes Inmutables de Esta Arquitectura

Estas leyes no son sugerencias: están automatizadas en [dependency-cruiser.config.mjs](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/dependency-cruiser.config.mjs) y bloquean el build (`bun run arch:check`) si alguien las rompe:

| # | Ley | Regla de CI que la vigila | Qué garantiza en el ERP |
| :-: | :--- | :--- | :--- |
| **1** | **Dependencias siempre hacia adentro:** `infrastructure` → `application` → `domain`. | `domain-no-infra-or-frameworks`, `application-no-infrastructure` | El negocio sobrevive aunque cambies Fastify, Zod o MongoDB. |
| **2** | **Dominio 100% puro:** `domain/` no hace I/O ni importa frameworks, BD ni `async`. | `domain-no-infra-or-frameworks` | Reglas críticas (`Money`, `Debe === Haber`, stock ≥ 0) se prueban en milisegundos. |
| **3** | **Aislamiento modular:** Ningún módulo importa `domain/`, `application/` ni `infrastructure/` de otro módulo. | `modules-no-cross-internal-imports`, `no-circular` | Evita el *"Big Ball of Mud"* y mantiene cada Bounded Context independiente. |
| **4** | **Multi-tenancy mecánico:** Ningún módulo importa `mongodb`/`bson` directamente. | `mongodb-only-in-shared-database` | Todo acceso a datos pasa por [TenantScopedCollection](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/shared/infrastructure/database/tenant-scoped-collection.ts) y [MongoUnitOfWork](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/shared/infrastructure/database/mongo-unit-of-work.ts). |

---

## 2. El Hexágono del ERP (Ports & Adapters)

```mermaid
flowchart LR
    subgraph Driving["Adaptadores de Entrada (Driving / Primarios)"]
        HTTP["Fastify v5 REST API + Zod + OpenAPI"]
        AUTH["Middleware Auth / RBAC / TenantContext"]
        OUTBOX_W["Outbox Relay & Workers (BullMQ)"]
        CLI["CLI / Migraciones / Seeds"]
    end

    subgraph Hex["Núcleo del Módulo (Independiente de Tecnología)"]
        IN_PORTS["Puertos de Entrada (Use Cases: Commands & Queries)"]
        DOM["Dominio (Entities, Aggregates, Value Objects, Domain Events, Invariants)"]
        OUT_PORTS["Puertos de Salida (Repository, Gateway, UnitOfWork, EventBus)"]
        PUB["Contrato Público (public/: Fachada & Integration Events)"]
    end

    subgraph Driven["Adaptadores de Salida (Driven / Secundarios)"]
        MONGO["MongoDB 8 (TenantScopedCollection + Decimal128 + ACID)"]
        OUTBOX_DB["outbox_events / idempotency_keys"]
        SEC["Argon2id / JWT / API Keys"]
        EXT["FiscalProviderPort / Webhooks HMAC / Email"]
    end

    HTTP --> AUTH --> IN_PORTS
    OUTBOX_W --> IN_PORTS
    CLI --> IN_PORTS
    PUB --> IN_PORTS

    IN_PORTS --> DOM
    IN_PORTS --> OUT_PORTS

    MONGO -. "implementa" .-> OUT_PORTS
    OUTBOX_DB -. "implementa" .-> OUT_PORTS
    SEC -. "implementa" .-> OUT_PORTS
    EXT -. "implementa" .-> OUT_PORTS
```

### Traducción práctica de términos

- **Driving Adapter (Entrada):** Quién *empuja* al sistema a hacer algo (un endpoint HTTP Fastify, un worker de eventos o un comando CLI). Solo traduce entrada externa → DTO del caso de uso → respuesta HTTP/RFC 9457.
- **Application (Casos de Uso):** Orquesta una acción concreta del usuario (`ConfirmSalesOrderUseCase`, `IssueInvoiceUseCase`). Abre transacción vía [UnitOfWorkPort](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/shared/application/unit-of-work.ts), carga agregados vía puertos, invoca reglas del dominio y guarda resultados + eventos.
- **Domain (Núcleo):** Modela el negocio real (`Money`, `SalesOrder`, `StockBalance`, `Invoice`, `JournalEntry`). Protege las invariantes que nunca se pueden violar.
- **Driven Adapter (Salida):** Implementa los puertos que el núcleo necesita para hablar con el mundo exterior (MongoDB 8, hashing Argon2id, proveedor fiscal, webhooks).

---

## 3. Anatomía Obligatoria de Cada Módulo ERP

Todo módulo de negocio dentro de `src/modules/<modulo>/` sigue exactamente esta estructura:

```text
src/modules/<modulo>/
├── domain/
│   ├── <aggregate>.entity.ts       # Entidad / AggregateRoot con invariantes y eventos
│   ├── <value-object>.vo.ts        # Value Objects inmutables (SKU, TaxRate, InvoiceNumber)
│   ├── <modulo>.events.ts          # DomainEvents inmutables del módulo
│   ├── <modulo>.errors.ts          # Errores de dominio específicos (extienden AppError)
│   └── <modulo>.repository.port.ts # Interfaces de repositorios/gateways (Puertos de Salida)
├── application/
│   ├── commands/                   # Casos de uso que mutan estado (1 clase = 1 acción)
│   ├── queries/                    # Casos de uso de lectura/reportes (paginación cursor-based)
│   ├── handlers/                   # Reacciones a eventos de otros módulos (idempotentes)
│   └── dtos/                       # Tipos de entrada/salida del caso de uso (sin Zod ni HTTP)
├── infrastructure/
│   ├── persistence/                # Repositorios Mongo (TenantScopedCollection) + BSON Mappers
│   ├── http/                       # Rutas Fastify v5 + schemas Zod + guards RBAC + OpenAPI
│   └── adapters/                   # Adaptadores externos (ej. Argon2, JWT, FiscalSandbox)
└── public/
    ├── <modulo>.facade.ts          # Única API in-process que otros módulos pueden importar
    ├── <modulo>.contracts.ts       # DTOs públicos inmutables de lectura/contrato
    └── <modulo>.integration-events.ts # Contratos de eventos publicados a otros módulos
```

> [!TIP]
> **Composition Root centralizado:** Ningún módulo se instancia a sí mismo. Todo el cableado concreto (*wiring*) vive en [container.ts](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/composition/container.ts) y el registro de rutas HTTP en [server.ts](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/composition/server.ts).

---

## 4. Mapeo Completo de la Lógica de Negocio ERP al Hexágono

Este mapa conecta directamente cada módulo de [PLAN.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/PLAN.md) y sus historias de [REQUERIMIENTOS_E_HISTORIAS.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/REQUERIMIENTOS_E_HISTORIAS.md) con su responsabilidad exacta por capa:

| Módulo (`HUs`) | `domain/` (Reglas e invariantes) | `application/` (Casos de uso clave) | `infrastructure/` (Adaptadores y colecciones) | `public/` (Contrato expuesto) |
| :--- | :--- | :--- | :--- | :--- |
| **`shared`** (`HU-00A`, `00B`, `13`, `19`, `30`–`32`) | `Money` (`10⁴`), `TenantId`, `Result`, `AppError`, `AggregateRoot`, `DomainEvent`, `Clock`, `IdGenerator`. | `TenantContextPort`, `UnitOfWorkPort`, `DatabaseHealthPort`, `Pagination`, `EventBusPort`, `IdempotencyPort`. | `AlsTenantContext`, `MongoDatabase`, `MongoUnitOfWork`, `TenantScopedCollection`, `Decimal128` mapper, `outbox_events`, `idempotency_keys`, Fastify RFC 9457. | Kernel compartido importable por todos los módulos. |
| **`tenancy`** (`HU-01`, `02`, `30`) | `Tenant`, `TenantSlug`, `PlanQuota`, `TenantSettings`. Regla: no cambiar moneda base si hay facturas emitidas. | `RegisterTenant`, `UpdateTenantSettings`, `GetCurrentTenant`, `CheckTenantQuota`. | `MongoTenantRepository` (`tenants`), rutas `/v1/tenants/*`. | `TenantLookupPort` (moneda base, TZ, cuotas activas). |
| **`iam`** (`HU-03`–`06`) | `User`, `Membership`, `Role`, `Permission`, `ApiKey`. Regla: no eliminar rol `OWNER` ni dejar tenant sin Owner activo. | `Login`, `RefreshSession` (rotación + detección de reuso), `SwitchTenant`, `InviteMember`, `ManageRoles`, `CreateApiKey`. | `Argon2PasswordHasher`, `JwtTokenService`, repositorios (`users`, `memberships`, `roles`, `refresh_tokens`, `api_keys`), guards HTTP Auth/RBAC. | `AuthVerifierPort`, `PermissionCheckerPort`, evento `TenantOwnerCreated`. |
| **`audit`** (`HU-07`) | `AuditEntry` inmutable (sin métodos de edición/borrado; sanitización de secretos). | `RecordAuditEntry`, `QueryAuditLog` (cursor-based), handlers de eventos críticos. | `MongoAuditRepository` (`audit_entries`, append-only), rutas `/v1/audit`. | `AuditWriterPort` + consumo pasivo de eventos Outbox. |
| **`catalog`** (`HU-08`–`10`, `12`) | `Product` (`STOCKABLE`/`SERVICE`), `Sku`, `TaxRate`, `PriceList`. Regla: precios ≥ 0 en `Money`, tasas 0–100%. | `CreateProduct`, `UpdateProduct`, `ResolveProductPrice`, `ManageTaxRates`, `ListProducts`. | Repositorios (`products`, `categories`, `tax_rates`, `price_lists`), índice `{ tenantId: 1, sku: 1 }` único, rutas `/v1/catalog/*`. | `CatalogPricingPort` (resolver SKU, tipo, impuesto y precio vigente). |
| **`parties`** (`HU-11`, `12`) | `Party` (`isCustomer`/`isSupplier`), `TaxProfile`, `Address`, `PaymentTerms`. Regla: tercero inactivo bloquea nuevas órdenes. | `CreateParty`, `UpdateParty`, `DeactivateParty`, `ListParties`. | `MongoPartyRepository` (`parties` con direcciones/contactos embebidos), rutas `/v1/parties/*`. | `PartyLookupPort` (validar cliente/proveedor activo + snapshot fiscal). |
| **`inventory`** (`HU-14`–`18`) | `Warehouse`, `StockBalance` (`onHand = available + reserved`), `StockMovement` inmutable. Regla: `available` nunca `< 0`, `SERVICE` rechazado. | `RecordMovement`, `TransferStock` (ACID), `ReserveStock` (concurrencia optimista), `ReleaseReservation`, `FulfillReservation`, `QueryKardex`. | Repositorios (`warehouses`, `stock_movements`, `stock_balances`, `stock_reservations`), `updateOneWithVersion`, rutas `/v1/inventory/*`. | `StockAvailabilityPort` + handlers para `SalesOrderConfirmed`, `GoodsReceiptPosted`, `SalesOrderCancelled`. |
| **`sales`** (`HU-20`–`22`) | `SalesQuote`, `SalesOrder` + `SalesOrderLine` embebidas. Máquina de estados `DRAFT → CONFIRMED → FULFILLED \| CANCELLED`; cálculo exacto en `Money`. | `CreateQuote`, `ConvertQuoteToOrder`, `ConfirmSalesOrder`, `FulfillSalesOrder`, `CancelSalesOrder`. | Repositorios (`sales_quotes`, `sales_orders`), middleware `Idempotency-Key`, rutas `/v1/sales/*`. | Eventos `SalesOrderConfirmed`, `SalesOrderFulfilled`, `SalesOrderCancelled` + `SalesOrderReadPort`. |
| **`purchasing`** (`HU-23`, `24`) | `PurchaseOrder`, `GoodsReceipt`. Regla: no recibir cantidad mayor al saldo pendiente; orden aprobada no editable. | `CreatePurchaseOrder`, `ApprovePurchaseOrder`, `RecordGoodsReceipt`. | Repositorios (`purchase_orders`, `goods_receipts`), rutas `/v1/purchasing/*`. | Evento `GoodsReceiptPosted` (dispara entrada `IN` en `inventory`). |
| **`billing`** (`HU-25`–`27`) | `Invoice` (inmutable al emitirse con snapshot fiscal), `CreditNote`, `Payment`, `InvoiceSequence`. Regla: pagos ≤ saldo pendiente; NC ≤ total facturado. | `CreateDraftInvoice`, `IssueInvoice` (secuencia atómica), `RecordPayment`, `IssueCreditNote`, `GetReceivablesAging`. | Repositorios (`invoices`, `invoice_sequences`, `credit_notes`, `payments`), `FiscalProviderPort` (adaptador sandbox), rutas `/v1/billing/*`. | Eventos `InvoiceIssued`, `PaymentRecorded`, `CreditNoteIssued`. |
| **`ledger`** (`HU-28`, `29`) | `Account`, `JournalEntry` + líneas embebidas. **Invariante irrompible:** `sum(debits) === sum(credits)` y ≥ 2 líneas. | `CreateAccount`, `PostJournalEntry`, `GetTrialBalance`, handlers automáticos desde `billing`. | Repositorios (`accounts`, `journal_entries`), agregaciones indexadas por `tenantId`, rutas `/v1/ledger/*`. | Consultas contables y balance de comprobación. |

---

## 5. Flujo End-to-End de un Caso Real (`HU-21`: Confirmar Orden de Venta)

Así viaja una petición real a través del hexágono sin mezclar responsabilidades:

```mermaid
sequenceDiagram
    participant Client as Cliente HTTP
    participant Route as sales/infrastructure/http (Fastify + Zod)
    participant Guard as Auth + RBAC + Idempotency + ALS
    participant UC as sales/application (ConfirmSalesOrderUseCase)
    participant Order as sales/domain (SalesOrder Aggregate)
    participant UoW as shared/infra (MongoUnitOfWork)
    participant Repo as sales/infra (MongoSalesOrderRepository)
    participant Outbox as outbox_events (MongoDB)
    participant Relay as Outbox Relay Worker
    participant Inv as inventory/application (Handler)

    Client->>Route: POST /v1/sales/orders/:id/confirm (Idempotency-Key)
    Route->>Guard: Valida JWT, permiso sales:order:confirm y carga TenantContext
    Guard->>UC: execute({ orderId })
    UC->>UoW: withTransaction(session)
    UC->>Repo: findById(orderId, session)
    Repo-->>UC: SalesOrder (dominio rehidratado)
    UC->>Order: order.confirm(clock.now())
    Note over Order: Valida estado DRAFT y líneas > 0; registra SalesOrderConfirmed
    UC->>Repo: save(order, session) con updateOneWithVersion
    UC->>Outbox: append(order.pullDomainEvents(), session)
    UoW-->>UC: COMMIT atómico (orden + evento juntos)
    UC-->>Route: ConfirmSalesOrderResult DTO
    Route-->>Client: 200 OK (JSON tipado + x-request-id)

    Relay->>Outbox: Lee SalesOrderConfirmed (PENDING)
    Relay->>Inv: ReserveStockOnSalesOrderConfirmed (idempotente)
    Inv-->>Relay: Stock reservado -> Outbox PROCESSED
```

### Plantilla visual del código por capa (ejemplo real de cómo se escribe)

**1. `domain/` — Regla pura (sin Fastify, sin MongoDB, sin `async`):**
```ts
// src/modules/sales/domain/sales-order.entity.ts
export class SalesOrder extends AggregateRoot {
  confirm(now: Date, eventId: string): void {
    if (this.status !== "DRAFT") {
      throw new DomainRuleError("Only DRAFT orders can be confirmed", {
        code: "SALES_ORDER_INVALID_STATE",
      });
    }
    if (this.lines.length === 0) {
      throw new DomainRuleError("Cannot confirm an empty order", {
        code: "SALES_ORDER_EMPTY",
      });
    }
    this.status = "CONFIRMED";
    this.confirmedAt = now;
    this.recordEvent({
      eventId,
      eventType: "sales.order.confirmed",
      aggregateType: "SalesOrder",
      aggregateId: this.id,
      tenantId: this.tenantId.value,
      occurredAt: now,
      schemaVersion: 1,
      payload: { orderId: this.id, lines: this.toReservationPayload() },
    });
  }
}
```

**2. `application/` — Orquestación usando solo Puertos:**
```ts
// src/modules/sales/application/commands/confirm-sales-order.use-case.ts
export class ConfirmSalesOrderUseCase {
  constructor(
    private readonly unitOfWork: UnitOfWorkPort,
    private readonly orders: SalesOrderRepositoryPort,
    private readonly outbox: OutboxPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: { orderId: string }): Promise<SalesOrderDto> {
    return this.unitOfWork.withTransaction(async (session) => {
      const order = await this.orders.findById(input.orderId, session);
      if (!order) throw new NotFoundError("Sales order not found");

      order.confirm(this.clock.now(), this.ids.generate());

      await this.orders.save(order, session);
      await this.outbox.append(order.pullDomainEvents(), session);
      return toSalesOrderDto(order);
    });
  }
}
```

**3. `infrastructure/` — Adaptador HTTP delgado (solo valida, delega y responde):**
```ts
// src/modules/sales/infrastructure/http/sales.routes.ts
app.post("/v1/sales/orders/:id/confirm", {
  preHandler: [requirePermission("sales:order:confirm"), withIdempotency()],
  schema: { params: orderIdParamsSchema, response: { 200: salesOrderResponseSchema } },
  handler: async (request) => {
    return deps.confirmSalesOrder.execute({ orderId: request.params.id });
  },
});
```

---

## 6. Reglas de Comunicación Entre Módulos (Cero Ciclos)

Para evitar acoplamiento de espagueti, los módulos se comunican solo por **dos mecanismos**:

| Tipo | Cuándo usarlo | Cómo funciona | Ejemplo en el ERP |
| :--- | :--- | :--- | :--- |
| **Síncrono (`public/` Facade)** | Lecturas/validaciones previas necesarias para aceptar un comando. | El módulo A importa únicamente el contrato de `modules/B/public/`. Nunca accede a la colección Mongo de B. | `sales` valida cliente activo vía `parties/public` y obtiene precio/impuesto vía `catalog/public`. |
| **Asíncrono (Transactional Outbox)** | Reacciones de negocio en otros módulos tras confirmar un hecho. | A guarda su agregado + evento en `outbox_events` en la misma transacción ACID; el Relay ejecuta handlers idempotentes en B. | `billing` emite `InvoiceIssued` → `ledger` crea asiento contable y `audit` guarda traza. |

### Grafo Acíclico de Dependencias Entre Módulos

```mermaid
flowchart TD
    SALES["sales"] -->|"public/ (sync)"| CAT["catalog"]
    SALES -->|"public/ (sync)"| PAR["parties"]
    PURCH["purchasing"] -->|"public/ (sync)"| CAT
    PURCH -->|"public/ (sync)"| PAR
    BIL["billing"] -->|"public/ (sync)"| PAR
    BIL -->|"public/ (sync)"| SALES

    SALES -. "Outbox Event" .-> INV["inventory"]
    PURCH -. "Outbox Event" .-> INV
    SALES -. "Outbox Event" .-> BIL
    BIL -. "Outbox Event" .-> LED["ledger"]

    TEN["tenancy"] -. "public/" .-> IAM["iam"]
    INV -. "Outbox Event" .-> AUD["audit"]
    BIL -. "Outbox Event" .-> AUD
    SALES -. "Outbox Event" .-> AUD
```

> [!NOTE]
> **Observa el flujo:** `catalog` y `parties` nunca dependen de `sales`, `purchasing` ni `billing`; `inventory` y `ledger` reaccionan por eventos sin importar lógica interna de `sales` o `billing`. Esto mantiene el grafo 100% acíclico.

---

## 7. Dónde Vive Cada Requerimiento No Funcional (`RNF-01` a `RNF-10`)

| RNF | Capa responsable | Mecanismo implementado o previsto |
| :--- | :--- | :--- |
| `RNF-01` Multi-Tenancy | `shared/infrastructure` + MongoDB | `AlsTenantContext` + `TenantScopedCollection` + `$jsonSchema` + índices `{ tenantId: 1, ... }` + regla `dependency-cruiser`. |
| `RNF-02` Auth & RBAC | `modules/iam/infrastructure` + `domain` | Argon2id, JWT corto + refresh token rotativo revocable, guards RBAC en rutas Fastify y API Keys hasheadas. |
| `RNF-03` Atomicidad ACID | `shared/application` + `shared/infrastructure` | `UnitOfWorkPort` → `MongoUnitOfWork` (`ClientSession` con `majority` en MongoDB 8 Replica Set). |
| `RNF-04` Precisión Monetaria | `shared/domain` + `shared/infrastructure` | Value Object `Money` (`bigint` escala `10⁴`) ↔ `BSON.Decimal128` (`decimal128.mapper.ts`). |
| `RNF-05` Idempotencia | `shared/infrastructure/http` + MongoDB | Middleware `Idempotency-Key` + colección `idempotency_keys` (índice único `{ tenantId: 1, key: 1 }` + TTL). |
| `RNF-06` Concurrencia Segura | `shared/domain` + `shared/infrastructure` | `AggregateRoot.version` + `TenantScopedCollection.updateOneWithVersion()` (`ConcurrencyError` 409) + `findOneAndUpdate` en `invoice_sequences`. |
| `RNF-07` Inmutabilidad | `domain/` + `infrastructure/persistence` | Repositorios append-only (`audit_entries`, `stock_movements`) y estados finales bloqueados (`ISSUED`, `POSTED`). |
| `RNF-08` Observabilidad / API | `composition/server.ts` + `shared/infra/http` | Pino correlacionado (`tenantId`, `requestId`), errores RFC 9457 (`problem-details.ts`), OpenAPI 3.1 automático desde Zod. |
| `RNF-09` Rendimiento | `shared/application` + `infrastructure` | Paginación cursor-based (`1..100` ítems) aprovechando `_id` UUIDv7 e índices compuestos; exports pesados vía BullMQ (`202`). |
| `RNF-10` Fronteras Hexagonales | Tooling / CI | `dependency-cruiser` (parser SWC sobre `src/`), `tsc --noEmit`, `biome check .` y Vitest. |

---

## 8. Estrategia de Testing Alineada al Hexágono

Cada capa se prueba al nivel más rápido y confiable posible:

| Capa probada | Carpeta | Qué se usa | Velocidad | Qué garantiza |
| :--- | :--- | :--- | :---: | :--- |
| **`domain/` + `application/`** | `tests/unit/` | Fakes/repositorios in-memory, `Clock` fijo, `IdGenerator` determinista. | Milisegundos | Todas las reglas de negocio, estados, `Money`, errores y flujos de casos de uso. |
| **`infrastructure/http/`** | `tests/e2e/` | `buildServer()` + `app.inject()` en memoria (sin puertos ni MongoDB real). | < 1 segundo | Validación Zod, status HTTP, RFC 9457, RBAC, headers `x-request-id` y contrato OpenAPI. |
| **`infrastructure/persistence/`** | `tests/integration/` | **MongoDB 8 Replica Set real** vía `@testcontainers/mongodb`. | Segundos | Transacciones ACID (commit/rollback), `$jsonSchema`, índices únicos/TTL, concurrencia optimista y aislamiento real Tenant A vs Tenant B. |

---

## 9. Receta Paso a Paso para Implementar Cada Historia (`HU-XX`)

Sigue siempre este orden **de adentro hacia afuera** al abordar una historia de [REQUERIMIENTOS_E_HISTORIAS.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/REQUERIMIENTOS_E_HISTORIAS.md):

1. **Dominio primero (`domain/`):** Crea/actualiza la entidad, Value Objects, invariantes, eventos de dominio y la interfaz del repositorio (`*.repository.port.ts`). Escribe inmediatamente los **tests unitarios** de todas las reglas y casos borde.
2. **Caso de uso (`application/`):** Implementa el Command o Query inyectando solo puertos (`UnitOfWorkPort`, repositorios, fachadas `public/`, `Clock`, `IdGenerator`). Prueba el flujo con repositorios in-memory.
3. **Migración MongoDB (`shared/infrastructure/migrations/definitions/`):** Define la colección con `$jsonSchema` exigiendo `tenantId` y los índices compuestos iniciando por `{ tenantId: 1, ... }`.
4. **Adaptador de persistencia (`infrastructure/persistence/`):** Implementa el repositorio usando **`TenantScopedCollection`** (nunca `db.collection()`) + mappers explícitos `Domain ↔ BSON Document` (`Decimal128` para `Money`).
5. **Adaptador HTTP (`infrastructure/http/`):** Crea las rutas Fastify v5 con schemas Zod (validación + OpenAPI 3.1 automático), permiso RBAC y `Idempotency-Key` si aplica.
6. **Contrato público (`public/`) y Wiring (`composition/`):** Expón solo lo mínimo necesario en `public/` y conecta dependencias en [container.ts](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/composition/container.ts) y [server.ts](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/composition/server.ts).
7. **Verificación completa:** Escribe tests E2E (`app.inject`) + test de integración multi-tenant y ejecuta `bun run verify` (`typecheck` + `lint` + `arch:check` + `test:unit` + `test:e2e`) y `bun run test:integration`.

---

## 10. Anti-Patrones Prohibidos (Qué Evitar Siempre)

| Anti-patrón ❌ | Por qué rompe la arquitectura | Forma correcta ✅ |
| :--- | :--- | :--- |
| Poner lógica de negocio o cálculos de totales dentro de un handler Fastify (`routes.ts`). | Queda atada a HTTP y no se puede reutilizar desde workers ni probar sin servidor. | Mover el cálculo al agregado/VO en `domain/` y orquestarlo desde `application/`. |
| Importar `mongodb`, `ObjectId` o `Decimal128` dentro de `domain/` o `application/`. | Acopla el negocio al motor de BD (además lo bloquea `dependency-cruiser`). | Usar `_id` UUIDv7 string, `Money` en dominio y mappers en `infrastructure/persistence/`. |
| Consultar `db.collection("products")` desde el módulo `sales`. | Rompe el encapsulamiento modular y el aislamiento multi-tenant. | Llamar a `modules/catalog/public/` o reaccionar a eventos vía Outbox. |
| Usar `number` de JavaScript para precios, impuestos o saldos. | Errores binarios (`0.1 + 0.2 !== 0.3`) corrompen facturas y contabilidad. | Usar siempre [Money](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/src/shared/domain/money.ts) (`bigint` escala `10⁴`) + `Decimal128`. |
| Pasar `tenantId` como parámetro suelto en cada método de repositorio y filtrar manualmente. | Un solo olvido causa fuga de datos entre clientes del SaaS. | Resolver `TenantContext` en middleware (`AlsTenantContext`) y usar siempre `TenantScopedCollection`. |
| Editar o borrar facturas emitidas, movimientos de Kardex o asientos publicados. | Viola trazabilidad legal/contable (`RNF-07`). | Generar contra-movimientos, notas de crédito o asientos de reversión inmutables. |
