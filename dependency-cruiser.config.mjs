/** @type {import("dependency-cruiser").IConfiguration} */
export default {
  forbidden: [
    {
      name: "domain-no-infra-or-frameworks",
      severity: "error",
      comment:
        "Domain layer must remain pure: zero imports from frameworks, databases, application, infrastructure, or composition root.",
      from: {
        path: "^(?:src|dist)/.*/domain/",
      },
      to: {
        path: "(^(?:src|dist)/.*/(infrastructure|application)/|^(?:src|dist)/composition/|node_modules/(fastify|@fastify|fastify-type-provider-zod|mongodb|bson|pino|zod)(/|$))",
      },
    },
    {
      name: "application-no-infrastructure",
      severity: "error",
      comment:
        "Application layer must depend only on domain and ports, never on infrastructure, composition root, Fastify, or MongoDB.",
      from: {
        path: "^(?:src|dist)/.*/application/",
      },
      to: {
        path: "(^(?:src|dist)/.*/infrastructure/|^(?:src|dist)/composition/|node_modules/(fastify|@fastify|mongodb|bson)(/|$))",
      },
    },
    {
      name: "mongodb-only-in-shared-database",
      severity: "error",
      comment:
        "Direct imports of mongodb/bson are forbidden outside shared database and migrations layers to enforce TenantScopedCollection.",
      from: {
        path: "^(?:src|dist)/",
        pathNot: "^(?:src|dist)/shared/infrastructure/(database|migrations)/",
      },
      to: {
        path: "node_modules/(mongodb|bson)(/|$)",
      },
    },
    {
      name: "modules-no-cross-internal-imports",
      severity: "error",
      comment:
        "Modules cannot import internal domain, application, or infrastructure files from another module; use modules/<name>/public/ instead.",
      from: {
        path: "^(?:src|dist)/modules/([^/]+)/",
      },
      to: {
        path: "^(?:src|dist)/modules/(?!$1/)[^/]+/(?:domain|application|infrastructure)/",
      },
    },
    {
      name: "shared-no-modules",
      severity: "error",
      comment:
        "Shared kernel and shared infrastructure cannot depend on business modules or the composition root.",
      from: {
        path: "^(?:src|dist)/shared/",
      },
      to: {
        path: "^(?:src|dist)/(modules|composition)/",
      },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies are forbidden across src/.",
      from: {
        path: "^(?:src|dist)/",
      },
      to: {
        circular: true,
      },
    },
  ],
  options: {
    parser: "swc",
    doNotFollow: {
      path: "node_modules",
    },
    tsConfig: {
      fileName: "tsconfig.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default"],
      mainFields: ["module", "main", "types", "typings"],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
