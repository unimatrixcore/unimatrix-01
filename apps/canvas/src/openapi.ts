import swagger from "@fastify/swagger";
import type { ApiContract } from "@unimatrix/shared";
import type { FastifyInstance, RouteOptions } from "fastify";
import { z } from "zod";

const errors = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), statusCode: z.number().int() }),
  requestId: z.string(),
});

function project(schema: z.ZodType, io: "input" | "output") {
  const projected = z.toJSONSchema(schema, { io });
  delete projected.$schema;
  return projected;
}

function projectQuery(schema: z.ZodType) {
  const projected = project(schema, "input");
  const properties = projected.properties;
  if (properties?.courseIds && typeof properties.courseIds === "object") {
    const wire = properties.courseIds.anyOf?.find(
      (alternative) => typeof alternative === "object" && alternative.type === "string",
    );
    if (!wire || typeof wire !== "object")
      throw new Error("Expected a JSON course ID query value.");
    properties.courseIds = {
      ...wire,
      description: 'One JSON array of 1–100 course ID strings, for example ["41","42"].',
    };
  }
  return projected;
}

export function registerCanvasOpenApi(app: FastifyInstance): void {
  app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: { title: "Canvas student HTTP API", version: "1.0.0" },
      components: {
        securitySchemes: {
          canvasKey: {
            type: "http",
            scheme: "bearer",
            description: "Resource-bound service API key",
          },
        },
      },
    },
    transform: ({ schema, url }) => ({ schema: { ...schema, hide: true }, url }),
  });
}

export function canvasOpenApiRoute(
  contract: ApiContract,
  capability: "canvas:read" | "canvas:status",
): Pick<RouteOptions, "method" | "url" | "config"> {
  return {
    method: contract.method,
    url: contract.path,
    config: {
      swaggerTransform: ({ url }) => ({
        url,
        schema: {
          description: `Requires ${capability}. Partial results use HTTP 200 with coverage and continuation where applicable.`,
          security: [{ canvasKey: [] }],
          ...(contract.querySchema === undefined
            ? {}
            : { querystring: projectQuery(contract.querySchema) }),
          response: {
            200: project(contract.responseSchema, "output"),
            default: {
              ...project(errors, "output"),
              description: "Request failed; inspect error.code and requestId.",
            },
          },
        },
      }),
    },
  };
}
