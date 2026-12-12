import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const testsDirectory = join(process.cwd(), 'supabase', 'tests');

// supabase/tests/fixtures/*.sql are setup scripts for
// scripts/c3b-auth-storage-verify.mjs, not standalone pgTAP tests. Some of them
// commit global state (e.g. media_storage_approve.sql enables
// private.safety_policy_config.pre_delivery_moderation_enabled), which would
// break every later test file in the same database.
const EXCLUDED_DIRECTORIES = new Set(['fixtures']);

function collectTests(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return EXCLUDED_DIRECTORIES.has(entry.name) ? [] : collectTests(path);
      }
      return /\.(sql|pg)$/.test(entry.name) ? [path] : [];
    })
    .sort();
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

const testFiles = collectTests(testsDirectory);
if (testFiles.length === 0) {
  throw new Error('No Supabase database tests were found.');
}
const testPaths = testFiles.map((file) => relative(process.cwd(), file));

// `supabase test db` collects supabase/tests recursively, so pass the files
// explicitly to skip fixtures/ there as well. The CLI resolves relative paths
// against the current directory and recommends absolute ones.
const official = run('npx', ['supabase', 'test', 'db', ...testFiles]);
const officialOutput = `${official.stdout ?? ''}${official.stderr ?? ''}`;
process.stdout.write(officialOutput);

if (official.status === 0 && !officialOutput.includes('Result: NOTESTS')) {
  process.exit(0);
}
if (!officialOutput.includes('Result: NOTESTS')) {
  process.exit(official.status ?? 1);
}

// Docker Desktop and Colima can expose an external-volume project to the
// Supabase CLI while leaving its bind-mounted tests directory empty inside the
// VM. Run the same transactional SQL directly in the already-running local
// Postgres container.
const config = readFileSync(join(process.cwd(), 'supabase', 'config.toml'), 'utf8');
const projectId = config.match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
if (!projectId) throw new Error('Could not resolve project_id from supabase/config.toml.');

const container = `supabase_db_${projectId}`;
process.stdout.write(`Falling back to direct pgTAP execution in ${container}.\n`);

const failures = [];
for (const [index, testPath] of testPaths.entries()) {
  const result = run(
    'docker',
    ['exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
    { input: readFileSync(testFiles[index], 'utf8') }
  );
  if (result.error) throw result.error;

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  const tapFailure =
    /(^|\n)\s*not ok\b/m.test(output) ||
    /Looks like you planned \d+ tests? but ran \d+/i.test(output) ||
    /Looks like you failed \d+ tests?/i.test(output);
  const failed = result.status !== 0 || tapFailure;
  if (failed) failures.push(testPath);

  process.stdout.write(`${failed ? 'FAIL' : 'ok  '} ${testPath}\n${output}`);
}

if (failures.length > 0) {
  process.stdout.write(
    `\nSupabase database tests failed: ${failures.length} of ${testPaths.length} files.\n` +
      failures.map((path) => `  - ${path}\n`).join('')
  );
  process.exit(1);
}

process.stdout.write(`Supabase database tests passed (${testPaths.length} files).\n`);
