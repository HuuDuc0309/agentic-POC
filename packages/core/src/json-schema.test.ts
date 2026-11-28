import { describe, expect, test } from "vitest";
import { z } from "zod";

import { UnsupportedSchemaError, zodToJsonSchema } from "./json-schema.js";

describe("zodToJsonSchema", () => {
  test("an object schema lists properties, required and description", () => {
    const schema = z
      .object({
        path: z.string().min(1).describe("relative path"),
        recursive: z.boolean().optional(),
      })
      .strict();

    expect(zodToJsonSchema(schema)).toEqual({
      type: "object",
      properties: {
        path: { type: "string", minLength: 1, description: "relative path" },
        recursive: { type: "boolean" },
      },
      required: ["path"],
      additionalProperties: false,
    });
  });

  test("optional and default fields are not required, and a default is published", () => {
    const schema = z.object({
      a: z.string().optional(),
      b: z.number().default(3),
      c: z.string(),
    });
    const json = zodToJsonSchema(schema);
    expect(json.required).toEqual(["c"]);
    expect(json.properties).toMatchObject({ b: { type: "number", default: 3 } });
  });

  test("string constraints become JSON Schema keywords", () => {
    const schema = z.object({
      s: z
        .string()
        .min(2)
        .max(5)
        .regex(/^[a-z]+$/),
    });
    expect(zodToJsonSchema(schema).properties).toMatchObject({
      s: { type: "string", minLength: 2, maxLength: 5, pattern: "^[a-z]+$" },
    });
  });

  test("integer, exclusive bounds and enum are preserved", () => {
    const schema = z.object({
      n: z.number().int().gt(0),
      max: z.number().lte(10),
      mode: z.enum(["read", "write"]),
    });
    expect(zodToJsonSchema(schema).properties).toMatchObject({
      n: { type: "integer", exclusiveMinimum: 0 },
      max: { type: "number", maximum: 10 },
      mode: { type: "string", enum: ["read", "write"] },
    });
  });

  test("arrays carry items and length bounds", () => {
    const schema = z.object({ tags: z.array(z.string()).min(1).max(3) });
    expect(zodToJsonSchema(schema).properties).toMatchObject({
      tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 },
    });
  });

  test("a union becomes anyOf, a literal becomes enum", () => {
    const schema = z.object({
      one: z.union([z.literal("a"), z.literal("b")]),
      two: z.literal(7),
    });
    expect(zodToJsonSchema(schema).properties).toMatchObject({
      one: { anyOf: [{ enum: ["a"] }, { enum: ["b"] }] },
      two: { enum: [7] },
    });
  });

  test("nullable folds into the type list", () => {
    const schema = z.object({ s: z.string().nullable() });
    expect(zodToJsonSchema(schema).properties).toMatchObject({ s: { type: ["string", "null"] } });
  });

  test("a refine is invisible to the published schema but keeps the shape", () => {
    const schema = z.object({ path: z.string() }).refine((value) => value.path !== "..");
    expect(zodToJsonSchema(schema)).toMatchObject({
      type: "object",
      properties: { path: { type: "string" } },
    });
  });

  test("an unsupported type fails at definition time, not at call time", () => {
    expect(() => zodToJsonSchema(z.object({ when: z.date() }))).toThrow(UnsupportedSchemaError);
    expect(() => zodToJsonSchema(z.object({ when: z.date() }))).toThrow(/ZodDate/);
  });

  test("record publishes additionalProperties from the value type", () => {
    const schema = z.object({ env: z.record(z.string()) });
    expect(zodToJsonSchema(schema).properties).toMatchObject({
      env: { type: "object", additionalProperties: { type: "string" } },
    });
  });
});
