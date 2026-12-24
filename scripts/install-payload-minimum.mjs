/**
 * Installs the oldest Payload 3 this plugin takes into compat/payload-3-minimum, for the tests that run
 * on it. The version comes from our own peerDependencies. The folder is not in Git: a package.json with
 * old versions in it would make GitHub warn about packages that nobody gets from us.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const range = read(new URL('../package.json', import.meta.url)).peerDependencies.payload
const version = /^\^(3\.\d+\.\d+)(?= |$)/.exec(range)?.[1]
if (!version) throw new Error(`No oldest Payload 3 in the peerDependencies: "${range}"`)

const folder = new URL('../compat/payload-3-minimum/', import.meta.url)
const manifest = JSON.stringify({
  name: 'payload-page-tree-compat-payload-3-minimum',
  private: true,
  type: 'module',
  dependencies: {
    ...Object.fromEntries(['@payloadcms/db-mongodb', '@payloadcms/db-postgres', '@payloadcms/db-sqlite', '@payloadcms/plugin-multi-tenant', 'payload'].map((name) => [name, version])),
    graphql: '^16.8.1',
  },
  // It imports chalk without asking for it
  pnpm: { packageExtensions: { '@payloadcms/plugin-multi-tenant@3': { dependencies: { chalk: '^4.1.2' } } } },
}, null, 2)

// Written last, so an install that failed is done again
const done = new URL('installed.json', folder)
if (existsSync(done) && readFileSync(done, 'utf8') === manifest) process.exit(0)

console.log(`Installing Payload ${version} into compat/payload-3-minimum`)
mkdirSync(folder, { recursive: true })
writeFileSync(new URL('package.json', folder), manifest)
const { error, status } = spawnSync('pnpm', [
  'install',
  '--ignore-workspace',
  '--no-lockfile',
  '--ignore-scripts',
  // In place of a lockfile: nothing that came out after this Payload, so that the same is installed every time
  '--config.resolution-mode=time-based',
  // pnpm's shared cache can lack the dates, and then it silently takes the newest after all
  '--cache-dir=.cache',
  // The admin panel, which these tests don't need. It would come in its newest version.
  '--config.auto-install-peers=false',
], { cwd: fileURLToPath(folder), stdio: 'inherit' })
if (error) throw error
if (status !== 0) process.exit(status ?? 1)

const installed = read(new URL('node_modules/payload/package.json', folder)).version
if (installed !== version) throw new Error(`Payload ${installed} was installed instead of ${version}`)
writeFileSync(done, manifest)
