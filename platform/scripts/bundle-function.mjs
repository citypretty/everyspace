// Joins one edge function and the shared files it imports into a single index.ts for deployment, the way the functions already
// on the project were deployed. No tools needed: the files stay TypeScript (the edge runtime reads it), their imports of each
// other are removed, and the shared files' `export` words are dropped so only the function's own exports remain.
//   node platform/scripts/bundle-function.mjs photo-tag > /tmp/index.ts
// Only functions listed in ORDER can be bundled: the order is each function's shared files, dependencies first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FUNCTIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'functions');
export const ORDER = {
  'photo-tag': ['_shared/anthropic.ts', '_shared/cors.ts', '_shared/photo-tag.ts'],
  'receipt-read': ['_shared/anthropic.ts', '_shared/cors.ts', '_shared/receipt.ts'],
};

const withoutLocalImports = (src) => src.replace(/^import\s+(?:type\s+)?[\s\S]*?from\s+'\.\.?\/[^']+';[ \t]*\n/gm, '');
const withoutExports = (src) => src.replace(/^export\s*\{[^}]*\};[ \t]*\n/gm, '').replace(/^export\s+(?=(?:async\s+)?(?:const|let|function|type|interface|class)\b)/gm, '');

/** @param {string} name a function folder under platform/supabase/functions */
export function bundle(name) {
  const shared = ORDER[name];
  if (!shared) throw new Error(`no bundle order for "${name}"`);
  const parts = [`// Bundled from platform/supabase/functions/${name}/index.ts (see the repository for the readable source).`];
  for (const rel of shared) parts.push(`// ---- ${rel}`, withoutExports(withoutLocalImports(fs.readFileSync(path.join(FUNCTIONS, rel), 'utf8'))).trim());
  parts.push(`// ---- ${name}/index.ts`, withoutLocalImports(fs.readFileSync(path.join(FUNCTIONS, name, 'index.ts'), 'utf8')).trim());
  const out = `${parts.join('\n\n')}\n`;
  if (/from\s+'\.\.?\//.test(out)) throw new Error('a local import is left in the bundle');
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.stdout.write(bundle(process.argv[2]));
