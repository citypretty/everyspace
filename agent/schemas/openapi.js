// @ts-check
// Builds docs/ai/openapi.yaml from the tool definitions, so the two cannot drift (a test compares them).
// The file is written as JSON, which is also valid YAML, so it can be checked without a YAML library.
//   node agent/schemas/openapi.js > docs/ai/openapi.yaml
import { pathToFileURL } from 'node:url';
import { TOOLS } from '../api/index.js';
import { ENVELOPE_SCHEMA, CONTRACT, CALCULATION_VERSION } from './envelope.js';

export function buildOpenApi() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Everyspace tool API',
      version: CALCULATION_VERSION.split('/')[1],
      summary: `Answers use the evidence envelope ${CONTRACT}.`,
      description: 'Describes the functions in agent/api. They are NOT served over HTTP today: they run in process and through the local MCP server. Each path is the shape an HTTP version would take.',
    },
    paths: Object.fromEntries(TOOLS.map((t) => [`/tools/${t.name}`, {
      post: {
        operationId: t.name,
        summary: t.title,
        description: t.description,
        requestBody: { required: true, content: { 'application/json': { schema: t.inputSchema } } },
        responses: { 200: { description: 'Evidence envelope. A refused input has error set.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/Envelope' } } } } },
      },
    }])),
    components: { schemas: { Envelope: ENVELOPE_SCHEMA } },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${JSON.stringify(buildOpenApi(), null, 2)}\n`);
}
