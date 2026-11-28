/**
 * zod -> JSON Schema.
 *
 * Two representations of one truth:
 *
 *   - the model reads JSON Schema (`input_schema` on the wire, and what an MCP
 *     server publishes in Phase 8);
 *   - the runtime validates with zod, because something has to check what the
 *     model actually sends and zod can say *which field* was wrong.
 *
 * Keeping both means they can drift: change the schema in one place and the
 * model is told something the validator no longer enforces. So the zod schema is
 * the single source and this file derives the published form from it.
 *
 * This module deliberately reads zod's `_def` internals. zod v3 does not expose a
 * supported introspection API, and the alternative — a second schema written by
 * hand — is exactly the drift this file exists to prevent. Anything unsupported
 * throws at *definition* time, when a developer can fix it, not at call time in
 * front of a model.
 */

import type { z } from "zod";

import type { JsonSchema } from "./tools.js";

/** Just the parts of a zod definition we translate. Read-only, structural. */
interface ZodDef {
  typeName?: string;
  description?: string;
  checks?: Array<{ kind?: string; value?: number; regex?: RegExp; inclusive?: boolean }>;
  values?: string[];
  value?: unknown;
  type?: z.ZodTypeAny;
  valueType?: z.ZodTypeAny;
  innerType?: z.ZodTypeAny;
  schema?: z.ZodTypeAny;
  options?: z.ZodTypeAny[];
  shape?: () => Record<string, z.ZodTypeAny>;
  unknownKeys?: string;
  defaultValue?: () => unknown;
  items?: z.ZodTypeAny[];
  minLength?: { value: number };
  maxLength?: { value: number };
  exactLength?: { value: number };
}

export class UnsupportedSchemaError extends Error {
  constructor(typeName: string) {
    super(
      `cannot publish a zod ${typeName} as JSON Schema; ` +
        "use object/array/string/number/boolean/enum/literal/union/record",
    );
    this.name = "UnsupportedSchemaError";
  }
}

/** Thrown at definition time, so a bad tool never reaches a model. */
export function zodToJsonSchema(schema: z.ZodTypeAny): JsonSchema {
  return convert(schema);
}

function defOf(schema: z.ZodTypeAny): ZodDef {
  return (schema as unknown as { _def: ZodDef })._def;
}

function convert(schema: z.ZodTypeAny): JsonSchema {
  const def = defOf(schema);
  const json = convertType(def);
  const description = def.description ?? defOf(innerOf(def)).description;
  if (description !== undefined && json.description === undefined) {
    json.description = description;
  }
  return json;
}

/** `.describe()` may sit on `.optional()`/`.default()` rather than the inner type. */
function innerOf(def: ZodDef): z.ZodTypeAny {
  return def.innerType ?? def.schema ?? def.type ?? schemaOfUnknown();
}

function schemaOfUnknown(): z.ZodTypeAny {
  // Only used to read an optional description; never converted.
  return { _def: {} } as unknown as z.ZodTypeAny;
}

function convertType(def: ZodDef): JsonSchema {
  switch (def.typeName) {
    case "ZodString":
      return stringSchema(def);
    case "ZodNumber":
      return numberSchema(def);
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodNull":
      return { type: "null" };
    case "ZodAny":
    case "ZodUnknown":
      return {};
    case "ZodLiteral":
      return { enum: [def.value] };
    case "ZodEnum":
      return { type: "string", enum: [...(def.values ?? [])] };
    case "ZodArray":
      return arraySchema(def);
    case "ZodObject":
      return objectSchema(def);
    case "ZodOptional":
    case "ZodDefault":
      return withDefault(convert(def.innerType ?? schemaOfUnknown()), def);
    case "ZodNullable":
      return nullable(convert(def.innerType ?? schemaOfUnknown()));
    case "ZodEffects":
      // A `.refine` cannot be expressed in JSON Schema. The published schema
      // describes the *shape*; the refinement still runs at call time.
      return convert(def.schema ?? schemaOfUnknown());
    case "ZodUnion":
      return { anyOf: (def.options ?? []).map((option) => convert(option)) };
    case "ZodRecord":
      return {
        type: "object",
        additionalProperties: def.valueType === undefined ? true : convert(def.valueType),
      };
    case "ZodTuple":
      return {
        type: "array",
        items: (def.items ?? []).map((item) => convert(item)),
        minItems: def.items?.length ?? 0,
        maxItems: def.items?.length ?? 0,
      };
    default:
      throw new UnsupportedSchemaError(def.typeName ?? "unknown");
  }
}

function stringSchema(def: ZodDef): JsonSchema {
  const json: JsonSchema = { type: "string" };
  for (const check of def.checks ?? []) {
    switch (check.kind) {
      case "min":
        json.minLength = check.value;
        break;
      case "max":
        json.maxLength = check.value;
        break;
      case "length":
        json.minLength = check.value;
        json.maxLength = check.value;
        break;
      case "regex":
        json.pattern = check.regex?.source;
        break;
      case "email":
        json.format = "email";
        break;
      case "url":
        json.format = "uri";
        break;
      case "uuid":
        json.format = "uuid";
        break;
      case "datetime":
        json.format = "date-time";
        break;
      default:
        // trim/toLowerCase and friends change the value; they are runtime
        // behaviour, not a constraint the model can satisfy.
        break;
    }
  }
  return json;
}

function numberSchema(def: ZodDef): JsonSchema {
  const integer = (def.checks ?? []).some((check) => check.kind === "int");
  const json: JsonSchema = { type: integer ? "integer" : "number" };
  for (const check of def.checks ?? []) {
    if (check.kind === "min" && check.value !== undefined) {
      if (check.inclusive === false) json.exclusiveMinimum = check.value;
      else json.minimum = check.value;
    } else if (check.kind === "max" && check.value !== undefined) {
      if (check.inclusive === false) json.exclusiveMaximum = check.value;
      else json.maximum = check.value;
    }
  }
  return json;
}

function arraySchema(def: ZodDef): JsonSchema {
  const json: JsonSchema = {
    type: "array",
    items: def.type === undefined ? {} : convert(def.type),
  };
  // zod v3 keeps array length bounds on the definition, not in `checks`.
  const min = def.minLength?.value;
  const max = def.maxLength?.value;
  const exact = def.exactLength?.value;
  if (exact !== undefined) {
    json.minItems = exact;
    json.maxItems = exact;
  } else {
    if (min !== undefined) json.minItems = min;
    if (max !== undefined) json.maxItems = max;
  }
  return json;
}

function objectSchema(def: ZodDef): JsonSchema {
  const shape = def.shape?.() ?? {};
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [key, child] of Object.entries(shape)) {
    properties[key] = convert(child);
    const childType = defOf(child).typeName;
    if (childType !== "ZodOptional" && childType !== "ZodDefault") required.push(key);
  }
  const json: JsonSchema = { type: "object", properties };
  if (required.length > 0) json.required = required;
  // strict(): say so, so the model knows an invented field will be rejected
  // rather than silently ignored.
  json.additionalProperties = def.unknownKeys !== "strict";
  return json;
}

function withDefault(json: JsonSchema, def: ZodDef): JsonSchema {
  if (def.defaultValue === undefined) return json;
  const value = def.defaultValue();
  // A default of `undefined` is a zod artefact, not something to publish.
  if (value !== undefined) json.default = value;
  return json;
}

function nullable(json: JsonSchema): JsonSchema {
  const type = json.type;
  if (typeof type === "string") return { ...json, type: [type, "null"] };
  return { anyOf: [json, { type: "null" }] };
}
