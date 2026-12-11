# Requerimientos e Historias de Usuario Paso a Paso — Enterprise Multi-Tenant ERP SaaS

Especificación funcional, no funcional y backlog ordenado paso a paso para implementar el backend **Enterprise Multi-Tenant ERP SaaS** definido en [PLAN.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/PLAN.md) (Node.js 24 LTS + TypeScript + Monolito Modular Hexagonal + MongoDB 8 Replica Set).

> [!TIP]
> **Cómo usar este documento:** Cada **Paso (0 al 6)** corresponde exactamente a una fase de [PLAN.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/PLAN.md). Ninguna historia depende de un paso posterior, por lo que el equipo puede implementar y validar verticalmente de arriba hacia abajo.

---

## 1. Convenciones y Prioridades

| Prefijo | Significado | Prioridad | Criterio |
| :--- | :--- | :---: | :--- |
| `RF-XX` | Requerimiento Funcional | **P0** | Bloqueante para seguridad, aislamiento o integridad financiera/stock. |
| `RNF-XX` | Requerimiento No Funcional | **P1** | Core operativo del MVP ERP. |
| `HU-XX` | Historia de Usuario (o Habilitador técnico `HU-00X`) | **P2** | Hardening Enterprise, contabilidad avanzada y automatización. |

---

## 2. Actores y Roles del Sistema

| Actor / Rol | Alcance | Responsabilidad principal |
| :--- | :--- | :--- |
| **Tenant Owner** | Por Tenant | Crea la empresa, administra suscripción/plan, configuración fiscal y tiene acceso total al tenant. |
| **Tenant Admin** | Por Tenant | Gestiona usuarios, invitaciones, roles RBAC, API Keys y catálogos maestros. |
| **Vendedor (`Sales Rep`)** | Por Tenant | Crea cotizaciones, confirma y gestiona órdenes de venta y consulta disponibilidad de stock. |
| **Almacenero (`Warehouse Manager`)** | Por Tenant | Administra almacenes, registra entradas/salidas/transferencias/ajustes en Kardex y despacha órdenes. |
| **Comprador (`Buyer`)** | Por Tenant | Crea y aprueba órdenes de compra a proveedores y registra recepciones de mercancía. |
| **Finanzas / Contador (`Accountant`)** | Por Tenant | Emite facturas y notas de crédito, registra pagos, gestiona plan de cuentas y revisa libro diario. |
| **Auditor (`Auditor`)** | Por Tenant | Acceso de solo lectura a `audit_entries`, Kardex, facturas y reportes financieros. |
| **Sistema Externo B2B** | Por Tenant (API Key) | Integra e-commerce, POS o sistemas externos vía API REST autenticada y recibe Webhooks. |

---

## 3. Requerimientos No Funcionales (RNF)

Aplican transversalmente a todos los pasos de implementación:

| ID | Categoría | Requerimiento | Criterio de verificación |
| :--- | :--- | :--- | :--- |
| `RNF-01` | **Aislamiento Multi-Tenant** | Ningún usuario o sistema de un Tenant A puede leer, modificar, eliminar ni agregar datos de un Tenant B. | Tests de integración cross-tenant + `TenantScopedCollection` obligatorio + `$jsonSchema` exigiendo `tenantId` + índices iniciando con `{ tenantId: 1 }`. |
| `RNF-02` | **Seguridad & Auth** | Contraseñas hasheadas con Argon2id, JWT de vida corta (≤ 15 min), refresh tokens rotativos revocables y API Keys almacenadas solo como hash (prefijo visible). | Suite de tests de auth: reuso de refresh token revoca familia de sesiones; RBAC rechaza con `403`. |
| `RNF-03` | **Atomicidad ACID** | Toda operación que modifique múltiples documentos o publique eventos en `outbox_events` debe ejecutarse en una transacción MongoDB (`ClientSession`). | Tests en MongoDB 8 Replica Set validando rollback completo ante fallo intermedio. |
| `RNF-04` | **Precisión Monetaria** | Prohibido usar `number`/`Double` para dinero o impuestos. Uso de `Money` en dominio y `BSON.Decimal128` en MongoDB. | Tests unitarios de redondeo/totales + `$jsonSchema` rechazando tipo `double` en campos monetarios. |
| `RNF-05` | **Idempotencia** | Comandos críticos (confirmar orden, emitir factura, registrar pago, mover stock) soportan cabecera `Idempotency-Key`. | Reintentar el mismo request devuelve la misma respuesta sin duplicar registros; mismo key con payload distinto devuelve `409 Conflict`. |
| `RNF-06` | **Concurrencia Segura** | Control optimista (`version`) en inventario y órdenes; incremento atómico transaccional en secuencias de facturas. | Test de carrera (10 requests paralelos sobre último stock) garantiza exactamente 1 éxito y 0 stock negativo. |
| `RNF-07` | **Inmutabilidad** | Facturas emitidas, movimientos de Kardex, asientos contables publicados y logs de auditoría nunca se editan ni borran físicamente. | Endpoints/repositorios carecen de `UPDATE`/`DELETE` destructivos; correcciones solo vía compensación o nota de crédito. |
| `RNF-08` | **Observabilidad & API** | Logs JSON estructurados con `requestId`, `tenantId`, `userId`; errores en formato RFC 9457 (`application/problem+json`); OpenAPI 3.1 siempre sincronizado. | `/docs` generado desde schemas Zod; `/health/live` y `/health/ready` operativos. |
| `RNF-09` | **Rendimiento** | Todos los listados usan paginación cursor-based (máx. 100 ítems/página); lecturas indexadas p95 < 200 ms; exportaciones grandes corren asíncronas (`202 Accepted`). | `explain()` sin `COLLSCAN` en consultas críticas de negocio. |
| `RNF-10` | **Arquitectura Hexagonal** | `domain/` sin imports de infra/framework; módulos sin imports internos cruzados; `mongodb` solo importado en `shared/infrastructure/database/`. | `dependency-cruiser` en CI sin violaciones + cobertura dominio ≥ 85%. |

---

## 4. Mapa de Requerimientos Funcionales (RF)

| Módulo | IDs | Resumen de capacidades requeridas | Paso |
| :--- | :--- | :--- | :---: |
| **Platform** | `RF-01` – `RF-02` | Healthchecks (API + MongoDB RS), OpenAPI, `TenantScopedCollection`, migraciones y UoW. | Paso 0 |
| **Tenancy** | `RF-03` – `RF-05` | Onboarding de tenant, configuración regional/moneda/fiscal, planes y cuotas. | Paso 1 |
| **IAM** | `RF-06` – `RF-10` | Auth JWT + refresh rotativo, membresías multi-tenant, RBAC por permisos y API Keys B2B. | Paso 1 |
| **Audit** | `RF-11` – `RF-12` | Registro automático inmutable de mutaciones y consulta filtrada por entidad/actor/fecha. | Paso 1 |
| **Catalog** | `RF-13` – `RF-16` | Categorías, tasas de impuestos, productos/servicios (SKU único por tenant) y listas de precios. | Paso 2 |
| **Parties** | `RF-17` – `RF-19` | Clientes/proveedores unificados, perfiles fiscales, direcciones y condiciones de pago. | Paso 2 |
| **Inventory** | `RF-20` – `RF-25` | Outbox transaccional, almacenes, Kardex inmutable, transferencias, reservas concurrentes y saldos. | Paso 3 |
| **Sales** | `RF-26` – `RF-29` | Idempotencia, cotizaciones, órdenes de venta, reserva automática, despacho y cancelación. | Paso 4 |
| **Purchasing** | `RF-30` – `RF-31` | Órdenes de compra con flujo de aprobación y recepción parcial/total ligada a inventario. | Paso 4 |
| **Billing** | `RF-32` – `RF-35` | Series/secuencias sin saltos, emisión de facturas con snapshot fiscal, pagos y notas de crédito. | Paso 5 |
| **Ledger** | `RF-36` – `RF-37` | Plan de cuentas por tenant y asientos automáticos de partida doble (`Debe === Haber`). | Paso 5 |
| **Enterprise Ops** | `RF-38` – `RF-40` | Rate limiting/cuotas por tenant, webhooks salientes firmados (HMAC) y exportación CSV asíncrona. | Paso 6 |

---

## 5. Historias de Usuario Paso a Paso

### Paso 0 — Fundación Técnica y Guardrails (Habilitadores)

#### `HU-00A` — Bootstrap del servidor HTTP, salud del sistema y OpenAPI
- **Módulo:** `composition` / `shared` | **Prioridad:** P0 | **Ref:** `RF-01`, `RNF-08`
- **Historia:** Como **ingeniero de plataforma**, quiero levantar el backend en Node.js 24 LTS con validación estricta de entorno, endpoints de salud y documentación OpenAPI automática, para garantizar operabilidad desde el primer despliegue.
- **Criterios de Aceptación:**
  - [ ] Al iniciar con variables de entorno faltantes o inválidas, el proceso falla rápido (fail-fast) indicando exactamente qué variable es incorrecta.
  - [ ] `GET /health/live` responde `200 OK` si el proceso está activo.
  - [ ] `GET /health/ready` verifica conexión a MongoDB y confirma que el nodo pertenece a un Replica Set activo (responde `503` si falla).
  - [ ] `GET /docs` expone la especificación OpenAPI 3.1 actualizada.
  - [ ] Errores no controlados y de validación devuelven `application/problem+json` (RFC 9457) con `requestId` sin exponer stack traces en producción.

#### `HU-00B` — Núcleo Multi-Tenant en MongoDB y Guardrails de Arquitectura
- **Módulo:** `shared` | **Prioridad:** P0 | **Ref:** `RF-02`, `RNF-01`, `RNF-03`, `RNF-04`, `RNF-10`
- **Historia:** Como **arquitecto de backend**, quiero contar con `TenantScopedCollection`, `MongoUnitOfWork`, Value Object `Money ↔ Decimal128`, runner de migraciones y reglas `dependency-cruiser`, para que ningún módulo rompa el aislamiento multi-tenant ni la arquitectura hexagonal.
- **Criterios de Aceptación:**
  - [ ] Invocar cualquier método de `TenantScopedCollection` sin `TenantContext` activo lanza un error explícito de seguridad.
  - [ ] `TenantScopedCollection` inyecta `{ tenantId }` automáticamente en `find`, `findOne`, `update*`, `delete*`, `insert*` y obliga `$match: { tenantId }` al inicio de cualquier `aggregate`.
  - [ ] `MongoUnitOfWork.withTransaction()` ejecuta operaciones con `ClientSession` y realiza rollback completo si ocurre una excepción.
  - [ ] `Money` opera con aritmética exacta (ej. `0.10 + 0.20 === 0.30`) y se serializa/deserializa a `BSON.Decimal128`.
  - [ ] `arch:check` falla si un archivo en `modules/*/domain/` importa infraestructura o si un módulo importa `mongodb` directamente.

---

### Paso 1 — Multi-Tenancy, IAM (RBAC) y Auditoría

#### `HU-01` — Onboarding de nueva empresa (Tenant)
- **Módulo:** `tenancy` + `iam` | **Prioridad:** P0 | **Ref:** `RF-03`, `RNF-03`
- **Historia:** Como **dueño de empresa (Tenant Owner)**, quiero registrar mi organización junto con mi cuenta administradora inicial, para empezar a operar mi ERP de forma aislada e inmediata.
- **Reglas de negocio:** El `slug` de la organización debe ser único globalmente; al crear el tenant se inicializan los roles RBAC predefinidos y la membresía `OWNER` en una sola transacción ACID.
- **Criterios de Aceptación:**
  - [ ] **Dado** un nombre de empresa, slug válido, moneda base ISO 4217 y datos del Owner, **cuando** invoco `POST /v1/tenants/register`, **entonces** se crean `tenant`, `user`, roles base y `membership` atómicamente y recibo `201 Created` con tokens de sesión.
  - [ ] **Dado** un `slug` ya existente, **cuando** intento registrar el tenant, **entonces** recibo `409 Conflict` sin crear registros huérfanos.

#### `HU-02` — Configuración regional, fiscal y de plan del Tenant
- **Módulo:** `tenancy` | **Prioridad:** P1 | **Ref:** `RF-04`, `RF-05`
- **Historia:** Como **Tenant Owner**, quiero consultar y actualizar la configuración de mi empresa (razón social, NIF/Tax ID, zona horaria, moneda base, formato fiscal), para que las órdenes y facturas reflejen los datos legales de mi negocio.
- **Criterios de Aceptación:**
  - [ ] Solo usuarios con permiso `tenancy:settings:write` pueden modificar la configuración; otros roles reciben `403 Forbidden`.
  - [ ] No se permite cambiar la moneda base del tenant si ya existen documentos financieros emitidos (regla de integridad contable).
  - [ ] `GET /v1/tenants/current` retorna la configuración y las cuotas del plan activo (ej. máximo de usuarios y almacenes).

#### `HU-03` — Autenticación segura y rotación de Refresh Tokens
- **Módulo:** `iam` | **Prioridad:** P0 | **Ref:** `RF-06`, `RNF-02`
- **Historia:** Como **usuario registrado**, quiero iniciar sesión con email/contraseña, renovar mi sesión automáticamente y cerrar sesión, para acceder de forma segura sin exponer credenciales permanentes.
- **Criterios de Aceptación:**
  - [ ] Las contraseñas se verifican con Argon2id y mensajes de error genéricos (`401`) para evitar enumeración de usuarios.
  - [ ] `POST /v1/auth/refresh` emite un nuevo par access/refresh token e invalida el refresh token anterior.
  - [ ] Si un refresh token ya rotado vuelve a utilizarse (posible robo), el sistema revoca toda la familia de tokens de esa sesión y responde `401`.
  - [ ] `POST /v1/auth/logout` revoca la sesión activa inmediatamente.

#### `HU-04` — Invitación de usuarios y membresía multi-organización
- **Módulo:** `iam` | **Prioridad:** P0 | **Ref:** `RF-07`
- **Historia:** Como **Tenant Admin**, quiero invitar colaboradores a mi empresa asignándoles un rol inicial, y como **usuario que pertenece a varias empresas**, quiero cambiar de tenant activo sin crear múltiples cuentas.
- **Criterios de Aceptación:**
  - [ ] `POST /v1/iam/invitations` genera una invitación con expiración (TTL) y valida la cuota de usuarios del plan del tenant.
  - [ ] Un usuario existente que acepta la invitación obtiene una nueva `membership` sin duplicar su registro en `users`.
  - [ ] `POST /v1/auth/switch-tenant` valida que el usuario tenga membresía activa en el tenant destino y emite un nuevo JWT acotado a ese `tenantId`.
  - [ ] Suspender una membresía bloquea inmediatamente el acceso del usuario a ese tenant sin afectar sus otros tenants.

#### `HU-05` — Gestión de Roles y Permisos granulares (RBAC)
- **Módulo:** `iam` | **Prioridad:** P0 | **Ref:** `RF-08`
- **Historia:** Como **Tenant Admin**, quiero crear roles personalizados y asignar permisos específicos por módulo (ej. `sales:order:create`, `billing:invoice:issue`), para aplicar el principio de mínimo privilegio en mi empresa.
- **Criterios de Aceptación:**
  - [ ] Cada endpoint protegido valida el permiso requerido antes de ejecutar el caso de uso.
  - [ ] Los roles del sistema (ej. `OWNER`) no pueden eliminarse ni quedar sin al menos un usuario Owner activo en el tenant.
  - [ ] Un rol creado en el Tenant A no es visible ni asignable en el Tenant B.

#### `HU-06` — API Keys B2B con scopes limitados
- **Módulo:** `iam` | **Prioridad:** P1 | **Ref:** `RF-09`, `RNF-02`
- **Historia:** Como **Tenant Admin**, quiero generar y revocar API Keys con permisos específicos (ej. solo `catalog:read` e `inventory:read`) y fecha de expiración opcional, para integrar sistemas externos sin usar contraseñas de usuarios.
- **Criterios de Aceptación:**
  - [ ] El secreto completo de la API Key se muestra **una sola vez** al crearse; en MongoDB solo se guarda su hash seguro y un prefijo identificable.
  - [ ] Los requests autenticados vía `X-Api-Key` resuelven automáticamente el `TenantContext` y aplican exactamente los scopes asignados a la llave.
  - [ ] Al revocar una API Key, cualquier request posterior con ella recibe `401 Unauthorized` de inmediato.

#### `HU-07` — Auditoría inmutable de mutaciones
- **Módulo:** `audit` | **Prioridad:** P0 | **Ref:** `RF-11`, `RF-12`, `RNF-07`
- **Historia:** Como **Auditor**, quiero que todas las operaciones críticas del ERP queden registradas de forma inmutable y consultable, para cumplir con controles internos y auditorías financieras.
- **Criterios de Aceptación:**
  - [ ] Cada entrada registra `tenantId`, `actorId`, `actorType` (`USER`/`API_KEY`/`SYSTEM`), `action`, `resourceType`, `resourceId`, `before`/`after` (sanitizado sin secretos), `correlationId` y `timestamp`.
  - [ ] No existen endpoints para modificar ni eliminar registros de `audit_entries`.
  - [ ] `GET /v1/audit` permite filtrar por rango de fechas, entidad, recurso y actor con paginación cursor-based, restringido a permiso `audit:read`.

---

### Paso 2 — Maestros ERP (`catalog` y `parties`)

#### `HU-08` — Gestión de Categorías y Tasas de Impuestos
- **Módulo:** `catalog` | **Prioridad:** P1 | **Ref:** `RF-13`
- **Historia:** Como **Tenant Admin**, quiero definir categorías de productos y tasas de impuestos (ej. IVA 16%, IVA 0%, Retención), para estandarizar la clasificación y el cálculo tributario en ventas y compras.
- **Criterios de Aceptación:**
  - [ ] Las tasas de impuesto usan porcentaje decimal exacto (0% a 100%) y pueden marcarse como activas/inactivas.
  - [ ] No se puede eliminar físicamente una tasa referenciada por productos o facturas; solo se desactiva para nuevos documentos.

#### `HU-09` — Gestión de Productos y Servicios
- **Módulo:** `catalog` | **Prioridad:** P1 | **Ref:** `RF-14`, `RNF-04`
- **Historia:** Como **Tenant Admin**, quiero crear, actualizar y desactivar productos físicos (`STOCKABLE`) y servicios (`SERVICE`) con SKU único por empresa, unidad de medida, precio base e impuesto asociado, para utilizarlos en inventario, ventas y compras.
- **Criterios de Aceptación:**
  - [ ] Índice único `{ tenantId: 1, sku: 1 }`: dos tenants distintos pueden tener el mismo SKU (`PROD-001`), pero el mismo tenant no puede duplicarlo (`409 Conflict`).
  - [ ] El precio base se almacena como `Money` (`Decimal128` + moneda) y no acepta montos negativos.
  - [ ] Los productos tipo `SERVICE` no generan movimientos de stock al venderse.

#### `HU-10` — Listas de precios configurables
- **Módulo:** `catalog` | **Prioridad:** P2 | **Ref:** `RF-15`
- **Historia:** Como **Tenant Admin**, quiero configurar listas de precios (ej. Minorista, Mayorista, VIP) con vigencia y moneda, para aplicar precios diferenciados por segmento de cliente.
- **Criterios de Aceptación:**
  - [ ] Una lista de precios define precios por `productId` con fecha `validFrom` / `validTo` opcional.
  - [ ] Si un producto no está en la lista asignada al cliente, el ERP hace fallback explícito al precio base del producto.

#### `HU-11` — Maestro unificado de Clientes y Proveedores (`parties`)
- **Módulo:** `parties` | **Prioridad:** P1 | **Ref:** `RF-17`, `RF-18`, `RF-19`
- **Historia:** Como **Vendedor o Comprador**, quiero registrar terceros con rol de cliente, proveedor o ambos, incluyendo identificación fiscal (NIF/RUC/RFC), direcciones, contactos y condiciones de pago (ej. Contado, Neto 30 días), para operar ventas, compras y facturación.
- **Criterios de Aceptación:**
  - [ ] Un mismo tercero puede tener flags `isCustomer: true` e `isSupplier: true` sin duplicar el registro maestro.
  - [ ] El identificador fiscal (`taxId`) es único por tenant (cuando está presente).
  - [ ] Direcciones y contactos se almacenan embebidos en el documento del tercero; desactivar un tercero impide crear nuevas órdenes, pero preserva integridad histórica.

#### `HU-12` — Búsqueda y paginación cursor-based estandarizada
- **Módulo:** `catalog` + `parties` | **Prioridad:** P1 | **Ref:** `RF-16`, `RNF-09`
- **Historia:** Como **consumidor de la API**, quiero filtrar, ordenar y paginar catálogos y terceros mediante cursores opacos, para obtener respuestas rápidas y consistentes incluso con decenas de miles de registros.
- **Criterios de Aceptación:**
  - [ ] Todos los listados aceptan `cursor`, `limit` (default 20, máx. 100) y filtros tipados (`search`, `isActive`, `categoryId`, `type`).
  - [ ] La respuesta devuelve `{ data: [...], pageInfo: { nextCursor, hasNextPage } }`.
  - [ ] Los tests verifican que no se repiten ni omiten registros al recorrer páginas consecutivas.

---

### Paso 3 — Inventario basado en Kardex Inmutable + Transactional Outbox

#### `HU-13` — Transactional Outbox y Relay de Eventos
- **Módulo:** `shared` | **Prioridad:** P0 | **Ref:** `RF-20`, `RNF-03`
- **Historia:** Como **arquitecto de backend**, quiero que los eventos de dominio se persistan en `outbox_events` dentro de la misma transacción ACID del agregado y sean despachados por un worker con reintentos, para garantizar comunicación confiable entre módulos sin pérdida de eventos.
- **Criterios de Aceptación:**
  - [ ] Si la transacción de negocio hace rollback, el evento tampoco queda en `outbox_events`.
  - [ ] El Outbox Relay procesa eventos en estado `PENDING`, marca `PROCESSED` al completar y aplica backoff exponencial ante fallos transitorios.
  - [ ] Al superar `maxRetries`, el evento pasa a estado `DEAD_LETTER` con el detalle del error para inspección/reproceso manual.
  - [ ] Los consumers son idempotentes (procesar dos veces el mismo `eventId` no duplica efectos).

#### `HU-14` — Gestión de Almacenes (`warehouses`)
- **Módulo:** `inventory` | **Prioridad:** P1 | **Ref:** `RF-21`
- **Historia:** Como **Almacenero**, quiero crear y administrar múltiples almacenes (bodegas/sucursales) con código único por tenant, para controlar existencias de forma independiente por ubicación.
- **Criterios de Aceptación:**
  - [ ] Índice único `{ tenantId: 1, code: 1 }` por almacén.
  - [ ] No se puede desactivar un almacén que mantenga stock disponible o reservado mayor a cero.

#### `HU-15` — Movimientos de Inventario en Kardex Inmutable
- **Módulo:** `inventory` | **Prioridad:** P0 | **Ref:** `RF-22`, `RNF-03`, `RNF-07`
- **Historia:** Como **Almacenero**, quiero registrar entradas (`IN`), salidas (`OUT`) y ajustes (`ADJUST`) de stock con motivo y referencia documental, para mantener una trazabilidad exacta y auditable del inventario.
- **Reglas de negocio:** Cada movimiento inserta un documento inmutable en `stock_movements` y actualiza la proyección `stock_balances` dentro de la **misma transacción ACID**. Prohibido editar o eliminar movimientos históricos.
- **Criterios de Aceptación:**
  - [ ] Una salida o ajuste negativo que deje `available < 0` es rechazada con error de dominio (`422 Unprocessable Entity`).
  - [ ] Los productos tipo `SERVICE` son rechazados en movimientos de inventario.
  - [ ] Cada movimiento guarda cantidad exacta, costo unitario (`Money`, cuando aplica), almacén, usuario actor y referencia (`sourceType`, `sourceId`).

#### `HU-16` — Transferencias atómicas entre Almacenes
- **Módulo:** `inventory` | **Prioridad:** P1 | **Ref:** `RF-23`, `RNF-03`
- **Historia:** Como **Almacenero**, quiero transferir stock de un Almacén Origen a un Almacén Destino en una sola operación, para que el inventario nunca quede descuadrado a mitad de camino.
- **Criterios de Aceptación:**
  - [ ] Dentro de una transacción ACID se registran simultáneamente `TRANSFER_OUT` en origen y `TRANSFER_IN` en destino vinculados por un mismo `transferId`.
  - [ ] Si el almacén origen no tiene stock disponible suficiente o ambos almacenes son iguales, la operación falla sin modificar ningún saldo.

#### `HU-17` — Reserva y liberación de stock con concurrencia optimista
- **Módulo:** `inventory` | **Prioridad:** P0 | **Ref:** `RF-24`, `RNF-06`
- **Historia:** Como **sistema de ventas**, quiero reservar y liberar stock por orden de venta usando control de concurrencia optimista (`version`), para impedir sobreventa cuando dos vendedores confirman órdenes simultáneamente sobre las últimas unidades.
- **Criterios de Aceptación:**
  - [ ] Al reservar: `available` disminuye y `reserved` aumenta en la misma cantidad; `onHand = available + reserved` permanece constante.
  - [ ] Test de concurrencia real en MongoDB Replica Set: si quedan 5 unidades y llegan 2 reservas simultáneas de 4 unidades cada una, exactamente 1 tiene éxito y la otra falla por stock insuficiente / conflicto de versión sin generar saldos negativos.
  - [ ] Liberar una reserva devuelve la cantidad de `reserved` a `available`; despachar (`FULFILL`) descuenta de `reserved` y `onHand` registrando movimiento `OUT`.

#### `HU-18` — Consulta de Saldos y Kardex Histórico
- **Módulo:** `inventory` | **Prioridad:** P1 | **Ref:** `RF-25`
- **Historia:** Como **Almacenero o Auditor**, quiero consultar el stock actual (`onHand`, `reserved`, `available`) por producto/almacén y el historial completo de movimientos (Kardex), para conciliar existencias físicas y detectar diferencias.
- **Criterios de Aceptación:**
  - [ ] `GET /v1/inventory/balances` filtra por `warehouseId`, `productId` y alertas de stock bajo (`belowReorderPoint`).
  - [ ] `GET /v1/inventory/movements` retorna el Kardex ordenado cronológicamente con paginación cursor-based.

---

### Paso 4 — Ciclo Comercial (`sales` y `purchasing`)

#### `HU-19` — Infraestructura de Idempotencia en Comandos Críticos
- **Módulo:** `shared` | **Prioridad:** P0 | **Ref:** `RF-26`, `RNF-05`
- **Historia:** Como **consumidor de la API**, quiero enviar la cabecera `Idempotency-Key` en comandos de negocio críticos, para poder reintentar ante cortes de red sin crear órdenes, facturas ni pagos duplicados.
- **Criterios de Aceptación:**
  - [ ] Si la llave ya fue procesada exitosamente para el mismo tenant y mismo fingerprint de payload, devuelve el mismo status HTTP y body almacenado.
  - [ ] Si la misma llave se reutiliza con un payload diferente, responde `409 Conflict`.
  - [ ] Si el primer request aún está en curso (`IN_PROGRESS`), un reintento simultáneo responde `409` / `425` evitando doble ejecución.
  - [ ] Los registros expiran automáticamente vía índice TTL en MongoDB (ej. 24h).

#### `HU-20` — Cotizaciones de Venta (`SalesQuote`)
- **Módulo:** `sales` | **Prioridad:** P1 | **Ref:** `RF-27`, `RNF-04`
- **Historia:** Como **Vendedor**, quiero crear y actualizar cotizaciones para un cliente con múltiples líneas, descuentos e impuestos calculados exactamente, para enviar propuestas comerciales sin comprometer inventario todavía.
- **Criterios de Aceptación:**
  - [ ] Crear una cotización **no** reserva inventario.
  - [ ] Los totales (`subtotal`, `discountTotal`, `taxTotal`, `grandTotal`) se calculan en dominio usando `Money` y se almacenan con snapshot del precio e impuesto de cada línea.
  - [ ] Una cotización expirada (`validUntil < now`) no puede convertirse en orden de venta.

#### `HU-21` — Creación y Confirmación de Orden de Venta (`SalesOrder`)
- **Módulo:** `sales` + `inventory` | **Prioridad:** P0 | **Ref:** `RF-28`, `RNF-03`, `RNF-05`
- **Historia:** Como **Vendedor**, quiero crear o convertir una cotización en Orden de Venta y confirmarla, para comprometer el pedido del cliente y disparar la reserva de inventario.
- **Máquina de estados:** `DRAFT → CONFIRMED → FULFILLED` (o `CANCELLED` desde `DRAFT`/`CONFIRMED`).
- **Criterios de Aceptación:**
  - [ ] Solo órdenes en `DRAFT` con al menos 1 línea válida y cliente activo pueden confirmarse.
  - [ ] Al confirmar (`POST /v1/sales/orders/:id/confirm`), el sistema reserva el stock de los ítems `STOCKABLE`, cambia estado a `CONFIRMED` y publica el evento `SalesOrderConfirmed` en `outbox_events`.
  - [ ] Si no hay stock suficiente para alguna línea, la confirmación falla claramente indicando qué SKU/almacén no tiene disponibilidad.

#### `HU-22` — Despacho (`Fulfill`) y Cancelación de Orden de Venta
- **Módulo:** `sales` + `inventory` | **Prioridad:** P1 | **Ref:** `RF-29`
- **Historia:** Como **Almacenero / Vendedor**, quiero marcar una orden confirmada como despachada o cancelarla antes del despacho, para mantener sincronizado el inventario real.
- **Criterios de Aceptación:**
  - [ ] Al despachar (`FULFILLED`), la reserva de stock se convierte en salida real (`OUT`) en el Kardex.
  - [ ] Al cancelar una orden `CONFIRMED` (no despachada), se liberan automáticamente sus reservas de stock y se registra motivo de cancelación en auditoría.
  - [ ] Una orden `FULFILLED` no puede cancelarse directamente (requiere flujo de devolución / nota de crédito).

#### `HU-23` — Órdenes de Compra (`PurchaseOrder`) con Aprobación
- **Módulo:** `purchasing` | **Prioridad:** P1 | **Ref:** `RF-30`
- **Historia:** Como **Comprador**, quiero crear órdenes de compra a proveedores y someterlas a aprobación por rol autorizado, para controlar el gasto y formalizar el reabastecimiento.
- **Máquina de estados:** `DRAFT → APPROVED → PARTIALLY_RECEIVED → RECEIVED` (o `CANCELLED`).
- **Criterios de Aceptación:**
  - [ ] Solo terceros activos con `isSupplier: true` pueden usarse como proveedor.
  - [ ] Aprobar requiere el permiso explícito `purchasing:order:approve` (separación de funciones).
  - [ ] Una orden `APPROVED` no permite editar cantidades ni precios sin cancelación o enmienda auditada.

#### `HU-24` — Recepción de Mercancía (`GoodsReceipt`) ligada a Inventario
- **Módulo:** `purchasing` + `inventory` | **Prioridad:** P1 | **Ref:** `RF-31`, `RNF-03`
- **Historia:** Como **Almacenero**, quiero registrar recepciones parciales o totales contra una Orden de Compra aprobada, para ingresar automáticamente la mercancía al Kardex del almacén destino.
- **Criterios de Aceptación:**
  - [ ] No se permite recibir una cantidad superior al saldo pendiente de cada línea de la orden de compra.
  - [ ] Cada recepción genera movimientos `IN` en `inventory` vinculados al `goodsReceiptId` y actualiza el estado de la orden (`PARTIALLY_RECEIVED` o `RECEIVED`).

---

### Paso 5 — Facturación y Contabilidad Base (`billing` y `ledger`)

#### `HU-25` — Series Fiscales y Emisión de Facturas Inmutables
- **Módulo:** `billing` | **Prioridad:** P0 | **Ref:** `RF-32`, `RF-33`, `RNF-04`, `RNF-06`, `RNF-07`
- **Historia:** Como **Contador / Finanzas**, quiero configurar series de facturación y emitir facturas (desde una Orden de Venta o de forma directa) con numeración correlativa sin saltos y snapshot fiscal inmutable, para cumplir con requisitos legales y contables.
- **Criterios de Aceptación:**
  - [ ] La numeración (ej. `FAC-000001`, `FAC-000002`) se asigna al **emitir** (no en borrador) mediante `findOneAndUpdate` atómico sobre `invoice_sequences` dentro de la misma transacción de emisión.
  - [ ] Al emitirse (`ISSUED`), se congela un snapshot completo de los datos fiscales del emisor, cliente, líneas, impuestos y moneda dentro del documento `invoices` (cambios posteriores en `parties` o `catalog` nunca alteran la factura emitida).
  - [ ] Una factura `ISSUED` es estrictamente inmutable y publica el evento `InvoiceIssued` en `outbox_events`.
  - [ ] Invoca el puerto `FiscalProviderPort` (adaptador sandbox en MVP) preparado para timbrado electrónico futuro.

#### `HU-26` — Registro de Pagos y Cuentas por Cobrar
- **Módulo:** `billing` | **Prioridad:** P0 | **Ref:** `RF-34`, `RNF-04`, `RNF-05`
- **Historia:** Como **Contador / Finanzas**, quiero registrar pagos parciales o totales contra una factura emitida (con método de pago y referencia bancaria), para llevar control exacto del saldo pendiente y vencimientos.
- **Criterios de Aceptación:**
  - [ ] Un pago no puede superar el saldo pendiente (`balanceDue`) de la factura (`422`).
  - [ ] La moneda del pago debe coincidir con la de la factura (o incluir tipo de cambio explícito).
  - [ ] El estado de la factura transiciona automáticamente: `ISSUED → PARTIALLY_PAID → PAID`, publicando `PaymentRecorded` en `outbox_events`.
  - [ ] `GET /v1/billing/receivables/aging` resume saldos vencidos por antigüedad (corriente, 1–30, 31–60, 61–90, +90 días).

#### `HU-27` — Notas de Crédito (Anulación / Devolución)
- **Módulo:** `billing` | **Prioridad:** P1 | **Ref:** `RF-35`, `RNF-07`
- **Historia:** Como **Contador / Finanzas**, quiero emitir Notas de Crédito parciales o totales vinculadas a una factura emitida, para revertir importes o anular cobros sin borrar jamás el documento original.
- **Criterios de Aceptación:**
  - [ ] La nota de crédito tiene su propia serie correlativa (ej. `NC-000001`), referencia obligatoria a `invoiceId` y motivo.
  - [ ] La suma de notas de crédito aplicadas a una factura no puede exceder el total facturado.
  - [ ] Reduce el saldo pendiente de la factura (o marca `VOIDED` si es total) y publica `CreditNoteIssued` para contra-asiento contable.

#### `HU-28` — Plan de Cuentas Contable por Tenant (`accounts`)
- **Módulo:** `ledger` | **Prioridad:** P2 | **Ref:** `RF-36`
- **Historia:** Como **Contador**, quiero gestionar un plan de cuentas jerárquico (Activo, Pasivo, Patrimonio, Ingresos, Gastos) propio de mi empresa y mapear cuentas por defecto (Cuentas por Cobrar, Ventas, IVA, Banco), para automatizar la contabilidad.
- **Criterios de Aceptación:**
  - [ ] Código de cuenta único por tenant (`{ tenantId: 1, code: 1 }`).
  - [ ] No se puede eliminar una cuenta que ya tenga movimientos en asientos publicados.

#### `HU-29` — Asientos Contables de Partida Doble Automáticos (`journal_entries`)
- **Módulo:** `ledger` | **Prioridad:** P2 | **Ref:** `RF-37`, `RNF-03`, `RNF-04`, `RNF-07`
- **Historia:** Como **Contador**, quiero que al emitirse facturas, notas de crédito o pagos se generen automáticamente asientos contables balanceados (`Debe === Haber`) y poder consultar el libro diario y balance de comprobación, para tener contabilidad en tiempo real sin doble captura.
- **Criterios de Aceptación:**
  - [ ] **Invariante de dominio irrompible:** Un `JournalEntry` **nunca** puede publicarse si `sum(debits) !== sum(credits)` o si tiene menos de 2 líneas.
  - [ ] Las líneas del asiento viven embebidas en el documento `journal_entries` para garantizar atomicidad de lectura/escritura.
  - [ ] Al consumir `InvoiceIssued`, `PaymentRecorded` o `CreditNoteIssued` vía Outbox, se genera el asiento correspondiente de forma idempotente (por `sourceEventId`).
  - [ ] `GET /v1/ledger/trial-balance` entrega el balance de comprobación por rango de fechas usando agregación indexada por `tenantId`.

---

### Paso 6 — Operación Enterprise (`Hardening & Scale`)

#### `HU-30` — Rate Limiting y Enforcement de Cuotas por Plan
- **Módulo:** `tenancy` + `shared` | **Prioridad:** P2 | **Ref:** `RF-38`
- **Historia:** Como **operador SaaS**, quiero aplicar límites de peticiones por minuto y cuotas de negocio (usuarios, almacenes, API keys) según el plan de cada tenant, para evitar el problema de *noisy neighbor* y habilitar monetización por tiers.
- **Criterios de Aceptación:**
  - [ ] Al superar el rate limit del tenant, la API responde `429 Too Many Requests` con cabeceras `Retry-After` y `X-RateLimit-*`.
  - [ ] Al alcanzar la cuota del plan (ej. límite de usuarios activos), el caso de uso retorna `403` / `402` con código de dominio `PLAN_QUOTA_EXCEEDED`.

#### `HU-31` — Webhooks Salientes Firmados (HMAC-SHA256)
- **Módulo:** `shared` / `integrations` | **Prioridad:** P2 | **Ref:** `RF-39`
- **Historia:** Como **integrador B2B de un tenant**, quiero suscribir endpoints HTTPS a eventos del ERP (ej. `sales.order.confirmed`, `invoice.issued`, `inventory.stock.low`) con firma criptográfica y reintentos automáticos, para sincronizar mis sistemas externos en tiempo real.
- **Criterios de Aceptación:**
  - [ ] Cada entrega incluye `X-Webhook-Signature` (HMAC-SHA256 con secreto por suscripción), `X-Webhook-Timestamp` y `X-Webhook-Id` (idempotencia).
  - [ ] Los envíos corren en workers BullMQ con backoff exponencial, timeout estricto y registro histórico de intentos/status HTTP.
  - [ ] Se validan URLs contra SSRF (bloqueando IPs privadas/loopback/metadata).

#### `HU-32` — Exportación Asíncrona de Reportes Masivos
- **Módulo:** `shared` + módulos ERP | **Prioridad:** P2 | **Ref:** `RF-40`, `RNF-09`
- **Historia:** Como **Contador o Almacenero**, quiero solicitar la exportación a CSV de grandes volúmenes (Kardex, Facturas, Libro Diario) en segundo plano y descargar el archivo cuando esté listo, para analizar datos sin saturar ni bloquear la API.
- **Criterios de Aceptación:**
  - [ ] `POST /v1/exports` valida permisos y rango, crea el job y responde `202 Accepted` con `exportId`.
  - [ ] El worker BullMQ lee de MongoDB mediante cursor en streaming (sin cargar todo en RAM) y genera el archivo acotado estrictamente al `tenantId` solicitante.
  - [ ] `GET /v1/exports/:id` muestra el estado (`PENDING`, `PROCESSING`, `COMPLETED`, `FAILED`) y enlace de descarga temporal al finalizar.

---

## 6. Matriz de Permisos RBAC Predefinidos (Referencia)

| Permiso / Scope | Owner | Admin | Vendedor | Almacenero | Comprador | Contador | Auditor |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `tenancy:settings:*` | ✅ | Lectura | Lectura | Lectura | Lectura | Lectura | Lectura |
| `iam:users:*` / `iam:roles:*` / `iam:apikeys:*` | ✅ | ✅ | — | — | — | — | — |
| `catalog:read` / `catalog:write` | ✅ / ✅ | ✅ / ✅ | ✅ / — | ✅ / — | ✅ / — | ✅ / — | ✅ / — |
| `parties:read` / `parties:write` | ✅ / ✅ | ✅ / ✅ | ✅ / ✅ | ✅ / — | ✅ / ✅ | ✅ / — | ✅ / — |
| `inventory:read` / `inventory:move` | ✅ / ✅ | ✅ / ✅ | ✅ / — | ✅ / ✅ | ✅ / — | ✅ / — | ✅ / — |
| `sales:order:*` | ✅ | ✅ | ✅ | Lectura + Fulfill | — | Lectura | Lectura |
| `purchasing:order:create` / `approve` / `receive` | ✅ / ✅ / ✅ | ✅ / ✅ / ✅ | — | — / — / ✅ | ✅ / ✅ / — | Lectura | Lectura |
| `billing:invoice:*` / `billing:payment:*` | ✅ | Lectura | Lectura | — | — | ✅ | Lectura |
| `ledger:*` | ✅ | — | — | — | — | ✅ | Lectura |
| `audit:read` | ✅ | ✅ | — | — | — | ✅ | ✅ |

---

## 7. Definition of Done (DoD) por Historia de Usuario

Una historia (`HU-XX`) se considera **terminada** únicamente cuando cumple todos estos puntos:

- [ ] **Dominio puro:** Reglas e invariantes implementadas en `domain/` con tests unitarios (casos felices + casos borde/error).
- [ ] **Persistencia segura:** Repositorio usando `TenantScopedCollection`, mapeo `Money ↔ Decimal128` y migración de índices compuestos + `$jsonSchema`.
- [ ] **Test de integración real:** Probado contra MongoDB Replica Set (Testcontainers), incluyendo verificación explícita de aislamiento entre Tenant A y Tenant B.
- [ ] **Contrato API:** Validación Zod en entrada, respuestas documentadas en OpenAPI 3.1 y errores en formato RFC 9457.
- [ ] **Seguridad y Auditoría:** Permiso RBAC verificado en la ruta y mutación registrada en `audit_entries` (cuando aplique).
- [ ] **Checks en verde:** `typecheck`, `lint`, `test` y `arch:check` (`dependency-cruiser`) pasando sin advertencias críticas.

---

## Siguiente Paso

1. Revisar prioridades o ajustar/quitar historias de algún paso si deseas un MVP más acotado (por ejemplo, completar primero **Pasos 0 → 4** y dejar Contabilidad/Webhooks para una segunda iteración).
2. Confirmar las decisiones técnicas pendientes en [PLAN.md](file:///c:/Users/yonat/OneDrive/Escritorio/nodejs/PLAN.md#L225-L235) (Framework HTTP, cliente MongoDB, gestor de paquetes) para iniciar el **Paso 0 (`HU-00A` y `HU-00B`)**.
