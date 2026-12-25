// Runs only to generate openapi.json and isn't part of the executable.
import { openapi } from "@soyts/core/openapi";
import { toJsonSchema } from "@valibot/to-json-schema";
import type * as v from "valibot";
import { createOrdersApp } from "./app.ts";
import { memoryDatabase } from "./db.ts";
import { createTokens } from "./token.ts";

// Only the routes are read and no request is handled, so stand-ins are enough.
const app = createOrdersApp({
  db: memoryDatabase([]),
  tokens: await createTokens("only-for-generating-the-document"),
  logger: console,
});

export default openapi(app, {
  info: { title: "Orders", version: "1.0.0" },
  // Valibot can't convert to JSON Schema by itself.
  convert: (schema, direction) =>
    toJsonSchema(schema as v.GenericSchema, {
      typeMode: direction,
      target: "draft-2020-12",
      // JSON Schema has no file type. With this format, Swagger UI shows a file picker.
      overrideSchema: ({ valibotSchema }) =>
        valibotSchema.type === "file" ? { type: "string", format: "binary" } : undefined,
      overrideAction: ({ valibotAction, jsonSchema }) =>
        valibotAction.type === "max_size"
          ? {
              ...jsonSchema,
              maxLength: (valibotAction as v.MaxSizeAction<File, number, undefined>).requirement,
            }
          : undefined,
    }),
});
