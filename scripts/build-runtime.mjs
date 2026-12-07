import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = dirname(dirname(fileURLToPath(import.meta.url)));

export async function buildRuntime(outfile) {
  const result = await build({
    absWorkingDir: project,
    entryPoints: ['src/runtime-inject.mjs'],
    outfile, write: Boolean(outfile),
    bundle: true,
    format: 'iife',
    globalName: 'KimiXToolsRuntime',
    platform: 'browser',
    target: ['chrome130'],
    legalComments: 'none',
    loader: { '.css': 'text' },
  });
  return result.outputFiles?.[0].text;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const output = resolve(process.argv[2] ?? 'dist/runtime.js');
  await buildRuntime(output);
  console.log(output);
}
