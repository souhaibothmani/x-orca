// Bundles the worker and its libraries into dist/: Orca installs a plugin from Git and never runs
// npm, so the committed dist/worker.mjs is what runs.
import { build } from 'esbuild'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * linkedom (the HTML reader the transaction-id library uses) can draw on a canvas when the
 * optional `canvas` package exists. Here it never does: a stand-in, so nothing native is needed.
 */
const noCanvas = {
  name: 'no-canvas',
  setup(b) {
    b.onResolve({ filter: /^canvas$/ }, () => ({ path: 'canvas', namespace: 'no-canvas' }))
    b.onLoad({ filter: /.*/, namespace: 'no-canvas' }, () => ({ contents: 'export default null', loader: 'js' }))
  }
}

const result = await build({
  entryPoints: { worker: 'src/worker.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  bundle: true,
  splitting: false,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  plugins: [noCanvas],
  // CommonJS parts (rettiwt-api's request builders) read require.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
  legalComments: 'none',
  // Spaces and syntax only: names stay readable in a review.
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: false,
  metafile: true
})

/** The licence of every package inside the bundle, in full: they ship with the plugin. */
async function notices() {
  const roots = new Set()
  for (const input of Object.keys(result.metafile.inputs)) {
    const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)
    if (m) roots.add(m[1])
  }
  const parts = []
  for (const root of [...roots].sort()) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    const files = (await readdir(root)).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f))
    const texts = await Promise.all(files.map((f) => readFile(join(root, f), 'utf8')))
    const license = typeof pkg.license === 'string' ? pkg.license : 'see below'
    parts.push(`${'='.repeat(78)}\n${pkg.name}@${pkg.version} (${license})\n${pkg.repository?.url ?? pkg.homepage ?? ''}\n\n${texts.join('\n\n') || `(no licence file in the package; package.json says: ${license})`}\n`)
  }
  await writeFile(
    'dist/THIRD-PARTY-LICENSES.txt',
    `dist/worker.mjs bundles the packages below (versions fixed by package-lock.json).\nThe plugin's own code is under the MIT licence (see LICENSE).\n\n${parts.join('\n')}`
  )
  return [...roots].map((r) => r.replace(/^.*node_modules\//, ''))
}
console.log('bundled:', (await notices()).join(', '))
