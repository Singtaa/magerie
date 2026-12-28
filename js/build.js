import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { sourceStamp } from '../scripts/source-stamp.mjs';
import { orderByIndex } from '../scripts/test-file-order.mjs';
import { bodyParts, bodyPartsAlias } from './body-parts.js';

const isWatch = process.argv.includes('--watch');
const isDev = process.argv.includes('--dev');
const isTest = process.argv.includes('--test');
const isBench = process.argv.includes('--bench');
const isFixture = process.argv.includes('--fixture');
// --warm <outfile>: stays up with the app bundle's esbuild context; each stdin line rebuilds it into <outfile>
// and prints {"ms","id"} (scripts/live-session-loop.mjs: a live push in ~0.2 s, not a cold build).
const warmIndex = process.argv.indexOf('--warm');
const warmOutfile = warmIndex !== -1 ? process.argv[warmIndex + 1] : '';
// --ready <file>, with --watch: written once the watch's first build is on disk. run.sh and run.ps1 start the
// app after it: that build rewrites the bundle, and an app already up reloads on it before the document it was
// opened with is open (scripts/check-watch-ready.mjs).
const readyIndex = process.argv.indexOf('--ready');
const readyFile = readyIndex !== -1 ? process.argv[readyIndex + 1] : '';

// --api=local|prod: which backend the app talks to (api.magerie.com vs the
// local wrangler dev worker on :8788).
//
// DECOUPLED from build mode on purpose. It used to ride NODE_ENV, so "watch
// mode" and "talks to localhost" were the same switch: you could not run a
// release-shaped build against a local API, or watch against production, and
// `./run.sh` silently wrote to PRODUCTION.
//
// The DEFAULT still follows build mode, so every existing command behaves
// exactly as before. In particular `npm run build` with no flags stays
// production, which is what scripts/release-*.sh calls - defaulting this to
// local would ship a release pointing at localhost, and the app would look
// fine while failing to sign in for every customer.
const apiIndex = process.argv.indexOf('--api');
const apiArg = apiIndex !== -1 ? process.argv[apiIndex + 1] : '';
if (apiArg && apiArg !== 'local' && apiArg !== 'prod') {
    console.error(`build: --api must be "local" or "prod" (got "${apiArg}")`);
    process.exit(1);
}
const apiTarget = apiArg || ((isWatch || isDev) ? 'local' : 'prod');

// Check for --filter flag (used with --bench and --test). --filter-file <path>
// reads the same value from a file: a list of hundreds of test files
// (test.ps1 -Affected) is past cmd.exe's 8191-character command line, which
// npm.cmd's arguments pass through on Windows.
const filterIndex = process.argv.indexOf('--filter');
const filterFileIndex = process.argv.indexOf('--filter-file');
const filterValue = filterFileIndex !== -1
  ? fs.readFileSync(process.argv[filterFileIndex + 1], 'utf8').replace(/^﻿/, '').trim()
  : filterIndex !== -1 ? process.argv[filterIndex + 1] : '';

// --graph <file> (with --test): write the whole test bundle's import graph,
// { "<file>": ["<file it imports>", ...] } relative to js/, and no bundle.
// scripts/affected-tests.mjs reads it, so the selector resolves imports
// exactly as the suite's own bundle does.
const graphIndex = process.argv.indexOf('--graph');
const graphOutfile = graphIndex !== -1 ? process.argv[graphIndex + 1] : '';

// Check for --shard flag: --shard 0/2 means shard index 0 of 2 total
const shardIndex = process.argv.indexOf('--shard');
const shardValue = shardIndex !== -1 ? process.argv[shardIndex + 1] : '';

// --shards N: every shard bundle of an N-shard run from ONE build. The shard
// bundles differ only in the __TEST_SHARD__ define, so the build is done once
// with a placeholder there, which must appear exactly once in the output, and
// each dist/test-bundle-<i>-<N>.js is that output with "i/N" in its place.
// test.sh used to run N whole builds one after another.
const shardsIndex = process.argv.indexOf('--shards');
const shardsValue = shardsIndex !== -1 ? process.argv[shardsIndex + 1] : '';
const shardsCount = shardsValue ? Number(shardsValue) : 0;
if (shardsValue && !(Number.isInteger(shardsCount) && shardsCount >= 1 && String(shardsCount) === shardsValue)) {
  console.error(`build: --shards must be a positive integer (got "${shardsValue}")`);
  process.exit(1);
}
if (shardsValue && shardValue) {
  console.error('build: pass --shard i/N or --shards N, not both');
  process.exit(1);
}
const SHARD_PLACEHOLDER = '@@MAGERIE_TEST_SHARD_PLACEHOLDER@@';

// Check for --example flag: npm run build:example -- <name>
const exampleIndex = process.argv.indexOf('--example');
const exampleName = exampleIndex !== -1 ? process.argv[exampleIndex + 1] : null;

// Check for --fixture flag: npm run build:fixture -- <name>
const fixtureIndex = process.argv.indexOf('--fixture');
const fixtureName = fixtureIndex !== -1 ? process.argv[fixtureIndex + 1] : null;

// Optional --out <path> to override the fixture's default outputPath
// (relative or absolute). Empty string = use the spec's default.
const fixtureOutIndex = process.argv.indexOf('--out');
const fixtureOutPath = fixtureOutIndex !== -1 ? process.argv[fixtureOutIndex + 1] : '';

// Optional --outfile <path>: where the app, example, or fixture bundle goes.
// CMake builds its own copy into the build dir this way
// (#1434), so a build ships the JS of its checkout whatever dist/ holds.
const outfileIndex = process.argv.indexOf('--outfile');
const bundleOutOverride = outfileIndex !== -1 ? process.argv[outfileIndex + 1] : undefined;
const mainOutfile = outfileIndex !== -1 ? bundleOutOverride : 'dist/bundle.js';
const fixtureOutfile = bundleOutOverride ?? 'dist/fixtures-bundle.js';

if (isFixture && fixtureOutIndex !== -1) {
  const bundlePath = path.resolve(fixtureOutfile);
  // The fixture wrappers run from the repo root. A direct run can also use js/.
  const documentPaths = fixtureOutPath ? [path.resolve('..', fixtureOutPath), path.resolve(fixtureOutPath)] : [];
  if (path.extname(fixtureOutPath ?? '').toLowerCase() !== '.mage' ||
      documentPaths.some(documentPath => documentPath.toLowerCase() === bundlePath.toLowerCase())) {
    console.error('build: --out needs a .mage document path separate from the bundle. Use --outfile to name the JS bundle.');
    process.exit(1);
  }
}

// Find example file - supports both flat and subfolder layouts
// e.g. "counter" finds src/examples/basics/counter.tsx or src/examples/counter.tsx
function findExample(name) {
  // Try exact path first (supports "basics/counter" syntax)
  const exactPath = `src/examples/${name}.tsx`;
  if (fs.existsSync(exactPath)) return exactPath;

  // Search subdirectories for the file
  const examplesDir = 'src/examples';
  for (const entry of fs.readdirSync(examplesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const subPath = path.join(examplesDir, entry.name, `${name}.tsx`);
      if (fs.existsSync(subPath)) return subPath;
    }
  }
  return null;
}

// List all available examples (flat + subfolders)
function listExamples() {
  const examplesDir = 'src/examples';
  const results = [];
  for (const entry of fs.readdirSync(examplesDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.tsx')) {
      results.push('  - ' + entry.name.replace('.tsx', ''));
    } else if (entry.isDirectory()) {
      for (const sub of fs.readdirSync(path.join(examplesDir, entry.name))) {
        if (sub.endsWith('.tsx')) {
          results.push(`  - ${entry.name}/${sub.replace('.tsx', '')}`);
        }
      }
    }
  }
  return results.sort();
}

// Validate example exists if specified
let resolvedExamplePath = null;
if (exampleName) {
  resolvedExamplePath = findExample(exampleName);
  if (!resolvedExamplePath) {
    console.error(`Error: Example '${exampleName}' not found`);
    console.error('\nAvailable examples:');
    console.error(listExamples().join('\n'));
    process.exit(1);
  }
}

// React and its JSX runtime are CommonJS: esbuild wraps a CommonJS module once
// per importing file (a namespace object, a getter closure per export). Our
// files reach them through one ESM re-export each (build-shims/), so the
// bundle wraps each once, not ~540 times (#922).
const reactShims = {
  'react': path.resolve('build-shims/react.js'),
  'react/jsx-runtime': path.resolve('build-shims/jsx-runtime.js'),
};
const oneReactWrap = {
  name: 'one-react-wrap',
  setup(build) {
    build.onResolve({ filter: /^react(\/jsx-runtime)?$/ }, (args) => {
      const fromShim = path.basename(path.dirname(args.importer)) === 'build-shims';
      return fromShim || args.importer.includes('node_modules') ? undefined : { path: reactShims[args.path] };
    });
  },
};

// The native sources this tree holds (#922 M18): the reconciler compares it
// with the binary's magerie.sourceStamp and warns on a difference. The app
// bundle reads it again at every build (below): a warm or watch builder
// outlives a native pull and relaunch, and stamped once at its start, every
// later push said it was built against the old tree (the live loop, 28 Oct
// 2026: `magerie ui version` called a right binary stale).
const SOURCE_STAMP = sourceStamp();

// Each app-bundle build gets a fresh id, also on the bundle's first line, so
// `magerie ui version` can tell whether the running app has the bundle on
// disk. A define is fixed for a whole watch session, so the bundle is built
// with placeholders of the id's and the stamp's length (inline sourcemaps stay
// valid) and every build's output gets a new id and the tree's stamp as it is
// written.
const BUNDLE_ID_PLACEHOLDER = '@@MAGERIE_BUNDLE_ID@@@@';
const SOURCE_STAMP_PLACEHOLDER = '@@MAGERIE_STAMP@';
const newBundleId = () => `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z-${randomBytes(3).toString('hex')}`;
if (newBundleId().length !== BUNDLE_ID_PLACEHOLDER.length) throw new Error('build: the bundle id and its placeholder differ in length');
if (SOURCE_STAMP.length !== SOURCE_STAMP_PLACEHOLDER.length) throw new Error('build: the source stamp and its placeholder differ in length');
let lastBundleId = '';
const bundleIdPlugin = {
  name: 'bundle-id',
  setup(build) {
    build.onEnd((result) => {
      if (!result.outputFiles) return;
      const id = newBundleId();
      const stamp = sourceStamp();
      lastBundleId = id;
      for (const f of result.outputFiles) {
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        fs.writeFileSync(f.path, f.text.split(BUNDLE_ID_PLACEHOLDER).join(id).split(SOURCE_STAMP_PLACEHOLDER).join(stamp));
      }
    });
  },
};

// Common build options shared between main and test bundles
const commonOptions = {
  plugins: [oneReactWrap],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: !isWatch,
  keepNames: true,
  sourcemap: isWatch ? 'inline' : false,
  // QuickJS doesn't have a global 'window' or 'document', so we define our own globals
  define: {
    'process.env.NODE_ENV': (isWatch || isDev) ? '"development"' : '"production"',
    '__DEV__': (isWatch || isDev) ? 'true' : 'false',
    // Backend target. Auth and /share MUST read this same value: signing in
    // against one backend and publishing to the other yields an invalid token
    // and a confusing 401.
    'process.env.MAGERIE_API': JSON.stringify(apiTarget),
    // #419 V2p: opt-in per-frame Video Render bake profiling. Build + run with
    // `MAGERIE_BAKE_PROFILE=1 ./run.sh` to get a stderr breakdown per baked frame.
    'process.env.MAGERIE_BAKE_PROFILE': JSON.stringify(process.env.MAGERIE_BAKE_PROFILE || ''),
    // True only in the --test bundle. Read by the share client to refuse
    // writes to a non-local backend: a default test build resolves the api
    // target to PRODUCTION, so one bake test that forgets to stub HTTP would
    // upload into the live share bucket. See share/client.ts.
    '__TEST_BUNDLE__': isTest ? 'true' : 'false',
    '__SOURCE_STAMP__': JSON.stringify(SOURCE_STAMP),
    '__BUNDLE_ID__': '""',
  },
  // Don't try to resolve node built-ins
  platform: 'neutral',
  mainFields: ['module', 'main'],
  // Path aliases
  alias: {
    'magerie-react': './src/magerie-react.ts',
    ...bodyPartsAlias,
  },
};

// Determine entry point based on flags
const mainEntryPoint = resolvedExamplePath || 'src/index.tsx';

// Main bundle options
const mainBuildOptions = {
  ...commonOptions,
  entryPoints: [mainEntryPoint],
  outfile: mainOutfile,
  define: {
    ...commonOptions.define,
    '__BUNDLE_ID__': JSON.stringify(BUNDLE_ID_PLACEHOLDER),
    '__SOURCE_STAMP__': JSON.stringify(SOURCE_STAMP_PLACEHOLDER),
  },
  banner: { js: `/*magerie-bundle-id:${BUNDLE_ID_PLACEHOLDER}*/` },
  plugins: [...commonOptions.plugins, bundleIdPlugin],
  write: false,
};

// --test --filter has TWO modes, decided here at bundle time:
//
//   file mode   the filter names test FILES exactly (comma-separated, with or
//               without a js/tests/ prefix or .test.tsx suffix). Only those
//               files + tests/bootstrap.tsx are bundled and every test in them
//               runs. This is the agent iteration loop: ~1s instead of booting
//               all ~700 registered modules to run one describe block.
//   title mode  anything else: the full suite is bundled and the runner keeps
//               the suites/tests whose titles contain the filter (runner.ts).
//
// File mode needs an EXACT basename match so a substring like "undo" cannot
// silently narrow a title-mode run (42 files test undo without "undo" in the
// name) to just the undo-named files.
//
// File mode shards too (--shards N with a file list: test.sh --affected over
// many files); the planner splits whatever suites the bundle holds. Only
// --shard i/N, a full run's shard replayed alone, takes no file list: it has
// to hold the full run's plan.
const testFilePaths = [];
function resolveTestFiles(filter) {
  if (!filter || shardValue) return null;
  const names = filter.split(',').map(s => s.trim()).filter(Boolean);
  if (names.length === 0) return null;
  const hits = new Map();
  for (const raw of names) {
    const base = path.basename(raw).replace(/\.(test\.)?(tsx|ts)$/, '').replace(/\.test$/, '');
    const candidates = [`tests/${base}.test.tsx`, `tests/${base}.test.ts`, ...(bodyParts ? [`tests/body-parts/${base}.test.tsx`] : [])];
    const hit = candidates.find(c => fs.existsSync(c));
    if (!hit) return null;
    hits.set(hit.slice('tests/'.length).replace(/\.(tsx|ts)$/, ''), `js/${hit}`);
  }
  // In index.tsx order, as a full run imports them, not the filter's (#1450).
  const files = orderByIndex([...hits.keys()]);
  for (const f of files) testFilePaths.push(hits.get(f));
  return files;
}
const testFileMode = isTest ? resolveTestFiles(filterValue) : null;
// File mode also writes the files it resolved, repo-root relative, one per
// line, to dist/test-bundle.files: test.sh --lane hands them to
// scripts/check-tests-tsc.mjs --files. Removed on every test build, so a
// title-mode or failed build never leaves a previous run's list behind.
const TEST_FILES_LIST = 'dist/test-bundle.files';

// The filtered lane (test.sh --lane and test.ps1 -Lane set MAGERIE_TEST_LANE=1)
// runs beside a full suite, so a test in it must not hold a machine-wide
// resource the suite takes too. Measured 2026-10-10 on the Mac with two suites
// at once: the fixed ports in tests/ports.ts collide across processes
// (http-loopback, mcp-http-hardening, terminal-cli-*) on any OS, and on macOS
// video-system-sleep posts real NSWorkspace sleep/wake notifications that every
// process receives (on Windows it sends WM_POWERBROADCAST to its own window
// only, so it stays allowed there). The metafile names every module the bundle
// pulls in, so a test reaching ports.ts through a helper is caught.
const isLane = isTest && process.env.MAGERIE_TEST_LANE === '1';
function laneRefusals(metafile) {
  const out = [];
  for (const [file, input] of Object.entries(metafile.inputs)) {
    if (input.imports.some(i => i.path === 'tests/ports.ts')) {
      out.push(`${file} imports tests/ports.ts: it binds a fixed test port the full suite also binds`);
    }
    if (process.platform === 'darwin' && /(^|\/)tests\/video-system-sleep\.test\.tsx$/.test(file)) {
      out.push(`${file} posts real system sleep/wake notifications that every Magerie process receives`);
    }
  }
  return out;
}

// Test bundles: every test file's module body starts by naming the file to
// the framework (__beginTestFile), so each top-level suite knows the file that
// registered it and a shard plan keeps a file's suites in one shard (#785; a
// leak-pair file's later suite checks what its first left behind). The call
// goes on line 1 ahead of the source, so line numbers stay put; the file's
// own imports are hoisted and still run first.
const testFileMarkerPlugin = {
  name: 'test-file-marker',
  setup(build) {
    build.onLoad({ filter: /[\\/]tests[\\/](body-parts[\\/])?[^\\/]+\.test\.tsx?$/ }, async (args) => {
      const source = await fs.promises.readFile(args.path, 'utf8');
      const file = path.basename(args.path).replace(/\.(tsx|ts)$/, '');
      const framework = path.basename(path.dirname(args.path)) === 'body-parts' ? '../framework' : './framework';
      const marker = `import { __beginTestFile as __mgBeginTestFile } from ${JSON.stringify(framework)}; __mgBeginTestFile(${JSON.stringify(file)}); `;
      return { contents: marker + source, loader: args.path.endsWith('.tsx') ? 'tsx' : 'ts' };
    });
  },
};

// This machine's own suite timings (build/suite-timings.local.json, written
// by a full test.ps1 run from what it measured): the shard planner lays them
// over the committed table (shard-plan.ts mergeLocalTimings), so the plan
// follows the machine between refreshes of the committed one. null when the
// file is absent or unreadable: the committed table alone, as before.
function readLocalSuiteTimings() {
  const file = path.resolve('..', 'build', 'suite-timings.local.json');
  try {
    if (!fs.existsSync(file)) return null;
    const local = JSON.parse(fs.readFileSync(file, 'utf8'));
    return local && typeof local === 'object' ? local : null;
  } catch (e) {
    console.warn(`suite timings: ${file} is not readable JSON (${e.message}); planning by the committed table`);
    return null;
  }
}

// Test bundle options — outfile varies for sharded builds
const testOutfile = shardValue ? `dist/test-bundle-${shardValue.replace('/', '-')}.js` : 'dist/test-bundle.js';
const testBuildOptions = {
  ...commonOptions,
  ...(testFileMode
    ? {
        stdin: {
          // bootstrap LAST: createApp() also assigns globalThis.bootstrap (see tests/index.tsx)
          contents: [...testFileMode.map(f => `import "./${f}"`), 'import "./bootstrap"'].join('\n'),
          resolveDir: path.resolve('tests'),
          sourcefile: 'tests/_file-mode-entry.tsx',
          loader: 'tsx',
        },
      }
    : { entryPoints: ['tests/index.tsx'] }),
  plugins: [...commonOptions.plugins, testFileMarkerPlugin],
  outfile: testOutfile,
  // A failure's frames read "bundle.js:<line>:<col>" in the minified bundle;
  // test.sh and test.ps1 map the first test frame through this
  // (scripts/map-test-stack.mjs, #922 H4). Shard bundles share one map.
  sourcemap: isWatch ? 'inline' : 'external',
  define: {
    ...commonOptions.define,
    '__TEST_FILTER__': JSON.stringify(testFileMode ? '' : filterValue),
    '__TEST_FILE__': JSON.stringify(testFileMode ? testFileMode.join(',') : ''),
    '__TEST_SHARD__': JSON.stringify(shardsValue ? SHARD_PLACEHOLDER : shardValue),
    '__SUITE_TIMINGS_LOCAL__': JSON.stringify(readLocalSuiteTimings()),
  },
};

// Benchmark bundle options
const benchBuildOptions = {
  ...commonOptions,
  entryPoints: ['tests/bench/index.tsx'],
  outfile: 'dist/bench-bundle.js',
  define: {
    ...commonOptions.define,
    '__BENCH_FILTER__': JSON.stringify(filterValue),
  },
};

// Fixture bundle options — one fixture per build invocation. esbuild
// always bundles `src/fixtures/index.ts` and injects `__FIXTURE_NAME__`
// as a compile-time constant; the index looks the name up in its
// registry and dispatches to `runFixture(spec)`. See
// `js/src/fixtures/README.md` for the full recipe.
function listFixtureFiles() {
  const dir = 'src/fixtures';
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')
                && f !== 'runner.ts' && f !== 'helpers.ts' && f !== 'index.ts')
    .map(f => '  - ' + f.replace('.ts', ''))
    .sort();
}

if (fixtureName) {
  const candidate = `src/fixtures/${fixtureName}.ts`;
  if (!fs.existsSync(candidate) && !(bodyParts && fs.existsSync(`src/fixtures/body-parts/${fixtureName}.ts`))) {
    console.error(`Error: Fixture '${fixtureName}' not found at ${candidate}`);
    const available = listFixtureFiles();
    if (available.length > 0) {
      console.error('\nAvailable fixtures:');
      console.error(available.join('\n'));
    }
    process.exit(1);
  }
}

const fixtureBuildOptions = fixtureName ? {
  ...commonOptions,
  entryPoints: ['src/fixtures/index.ts'],
  outfile: fixtureOutfile,
  define: {
    ...commonOptions.define,
    '__FIXTURE_NAME__': JSON.stringify(fixtureName),
    '__FIXTURE_OUTPUT_PATH__': JSON.stringify(fixtureOutPath),
  },
} : null;

async function build() {
  if (warmOutfile) {
    const ctx = await esbuild.context({ ...mainBuildOptions, outfile: warmOutfile });
    const rebuild = async () => {
      const t = performance.now();
      try {
        await ctx.rebuild();
        console.log(JSON.stringify({ ms: Math.round(performance.now() - t), id: lastBundleId }));
      } catch (e) {
        console.log(JSON.stringify({ error: String(e.message ?? e) }));
      }
    };
    let queue = Promise.resolve();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', () => { queue = queue.then(rebuild); });
    process.stdin.on('end', () => ctx.dispose().then(() => process.exit(0)));
  } else if (isWatch) {
    // Watch mode - build main bundle (or example)
    // The ready file after the bundle-id plugin, which writes the bundle: esbuild runs end callbacks in order.
    let ready = !readyFile;
    const readyPlugin = { name: 'ready', setup(build) { build.onEnd(() => { if (!ready) { ready = true; fs.writeFileSync(readyFile, ''); } }); } };
    const ctx = await esbuild.context({ ...mainBuildOptions, plugins: [...mainBuildOptions.plugins, readyPlugin] });
    await ctx.watch();
    const target = resolvedExamplePath || 'src/index.tsx';
    console.log(`Watching ${target} for changes...`);

    // Clean up esbuild context on termination to prevent orphaned processes
    let disposing = false;
    const cleanup = () => {
      if (disposing) return;
      disposing = true;
      ctx.dispose().then(() => process.exit(0));
    };
    process.on('SIGTERM', cleanup);
    process.on('SIGINT', cleanup);
  } else if (isTest && graphOutfile) {
    // The whole suite's import graph (index.tsx, every registered file), no bundle written.
    const { metafile } = await esbuild.build({ ...testBuildOptions, entryPoints: ['tests/index.tsx'], stdin: undefined, metafile: true, write: false });
    const graph = {};
    for (const [file, input] of Object.entries(metafile.inputs)) {
      graph[file] = input.imports.filter(i => !i.external).map(i => i.path);
    }
    fs.mkdirSync(path.dirname(path.resolve(graphOutfile)), { recursive: true });
    fs.writeFileSync(graphOutfile, JSON.stringify(graph));
    console.log(`Graph written: ${graphOutfile} (${Object.keys(graph).length} files)`);
  } else if (isTest) {
    // Test mode - build test bundle
    if (isLane && !testFileMode) {
      console.error('The lane: the filter must name test files exactly (file mode). A title filter bundles the');
      console.error('whole suite, which includes tests that bind fixed ports the full suite beside it binds.');
      process.exit(2);
    }
    fs.rmSync(TEST_FILES_LIST, { force: true });
    if (shardsValue) {
      // One build, N shard bundles (see --shards above). Remove the old ones
      // first, so a failure here can never leave a previous run's bundles.
      for (let i = 0; i < shardsCount; i++) fs.rmSync(`dist/test-bundle-${i}-${shardsCount}.js`, { force: true });
      const out = await esbuild.build({ ...testBuildOptions, write: false });
      const text = out.outputFiles.find(f => f.path.endsWith('.js'))?.text ?? '';
      const at = text.split(SHARD_PLACEHOLDER).length - 1;
      if (at !== 1) {
        console.error(`build --shards: the shard placeholder appears ${at} times in the test bundle, not once; cannot derive the shard bundles`);
        process.exit(1);
      }
      fs.mkdirSync('dist', { recursive: true });
      // One map for every shard: each differs from the build only in the
      // shard string on one line (scripts/map-test-stack.mjs).
      const map = out.outputFiles.find(f => f.path.endsWith('.js.map'));
      if (map) fs.writeFileSync(`${testOutfile}.map`, map.text);
      for (let i = 0; i < shardsCount; i++) {
        fs.writeFileSync(`dist/test-bundle-${i}-${shardsCount}.js`, text.replace(SHARD_PLACEHOLDER, () => `${i}/${shardsCount}`));
      }
      console.log(`Build complete: dist/test-bundle-{0..${shardsCount - 1}}-${shardsCount}.js (one build, ${shardsCount} shards)`);
      return;
    }
    const result = await esbuild.build(isLane ? { ...testBuildOptions, metafile: true } : testBuildOptions);
    if (isLane) {
      const refused = laneRefusals(result.metafile);
      if (refused.length > 0) {
        fs.rmSync(testOutfile, { force: true });
        console.error('The lane refuses this run; these tests cannot share the machine with a full suite:');
        for (const r of refused) console.error(`  ${r}`);
        console.error(process.platform === 'win32'
          ? 'Run them with plain -Filter, not -Lane, while no other suite runs here.'
          : 'Run them with plain --filter, not --lane, while no other suite runs here.');
        process.exit(2);
      }
    }
    if (testFileMode) fs.writeFileSync(TEST_FILES_LIST, testFilePaths.join('\n') + '\n');
    console.log(testFileMode
      ? `Build complete: ${testOutfile} (file mode: ${testFileMode.join(", ")})`
      : `Build complete: ${testOutfile}`);
  } else if (isBench) {
    // Benchmark mode - build benchmark bundle
    await esbuild.build(benchBuildOptions);
    console.log('Build complete: dist/bench-bundle.js');
  } else if (isFixture) {
    // Fixture mode - build a single fixture as a self-contained bundle
    if (!fixtureBuildOptions) {
      console.error('Error: --fixture requires a fixture name. Usage: --fixture <name>');
      process.exit(1);
    }
    await esbuild.build(fixtureBuildOptions);
    console.log(`Build complete: ${fixtureOutfile} (fixture: ${fixtureName})`);
  } else {
    // Normal build - build main bundle (or example)
    await esbuild.build(mainBuildOptions);
    const source = resolvedExamplePath || 'src/index.tsx';
    console.log(`Build complete: ${mainOutfile} (from ${source})`);
    // Build-time half of "you can always tell which backend you are on"; the
    // Publish node's status row is the runtime half.
    console.log(`Backend: ${apiTarget === 'local' ? 'LOCAL (localhost:8788)' : 'PRODUCTION (api.magerie.com)'}`);
  }
}

build();
