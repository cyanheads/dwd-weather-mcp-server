/**
 * @fileoverview The JSON Schemas of a tool as `tools/list` publishes them, and the fields in one that say nothing about
 * themselves.
 * @module tests/helpers/published-schema
 */

import type { z } from '@cyanheads/mcp-ts-core';

export interface PublishedInput {
  properties: Record<string, Record<string, unknown>>;
  required?: string[];
  type: 'object';
}

/** The call the MCP SDK makes when it lists a tool. */
export function publishedInput(schema: z.ZodObject): PublishedInput {
  const { jsonSchema } = schema['~standard'];
  return jsonSchema.input({ target: 'draft-2020-12' }) as unknown as PublishedInput;
}

/** The same for what a tool returns. */
export function publishedOutput(schema: z.ZodObject): Record<string, unknown> {
  const { jsonSchema } = schema['~standard'];
  return jsonSchema.output({ target: 'draft-2020-12' });
}

type Schema = Record<string, unknown>;

const isObject = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The part of `root` that a `$ref` such as `#/$defs/station` stands for, with the description given beside it. */
function follow(schema: Schema, root: Schema): Schema {
  if (typeof schema.$ref !== 'string') return schema;
  let target: unknown = root;
  for (const key of schema.$ref.split('/').slice(1)) target = isObject(target) && target[key];
  if (!isObject(target)) throw new Error(`Nothing at ${schema.$ref}`);
  return { ...target, ...schema };
}

/** The paths of all fields in a JSON Schema, however deep, that have no description, such as `rows[].time`. */
export function undescribedFields(root: Schema): string[] {
  const visit = (schema: unknown, path: string): string[] => {
    if (!isObject(schema)) return [];
    const { $ref: _, ...node } = follow(schema, root);
    const fields = Object.entries(isObject(node.properties) ? node.properties : {}).flatMap(
      ([name, field]) => {
        const at = path === '' ? name : `${path}.${name}`;
        const description = isObject(field) && follow(field, root).description;
        const isDescribed = typeof description === 'string' && description.trim() !== '';
        return [...(isDescribed ? [] : [at]), ...visit(field, at)];
      },
    );
    const choices = [node.allOf, node.anyOf, node.oneOf].filter(Array.isArray).flat();
    return [
      ...fields,
      ...visit(node.items, `${path}[]`),
      ...visit(node.additionalProperties, `${path}{}`),
      ...choices.flatMap((choice) => visit(choice, path)),
    ];
  };
  return visit(root, '');
}
