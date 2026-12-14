#!/usr/bin/env node
/**
 * `npx nitro-list-explain <path>` (or `node bin/nitro-list-explain.mjs <dir-or-file>`)
 *
 * Scans TSX/JSX files with `@nhcorrea/react-native-nitro-list/babel` in dry-run analysis mode
 * and prints per-list native compilation coverage, compiled fields/islands, and actionable
 * bailout fix hints.
 */

import {readdirSync, readFileSync, statSync} from 'node:fs';
import {extname, join, relative, resolve} from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const autoIslands = args.includes('--auto-islands');
const targetArg = args.find((a) => !a.startsWith('-')) || 'src';
const rootDir = resolve(process.cwd(), targetArg);

let transformSync;
try {
  ({transformSync} = require('@babel/core'));
} catch {
  console.error('Error: @babel/core is required to run nitro-list-explain.');
  process.exit(1);
}

let nitroListBabelPlugin;
try {
  nitroListBabelPlugin = require('../lib/commonjs/babel/index.js').default;
} catch {
  console.error('Error: Run `npm run build` first so lib/commonjs/babel/index.js exists.');
  process.exit(1);
}

const VALID_EXTS = new Set(['.tsx', '.jsx', '.ts', '.js']);
const IGNORE_DIRS = new Set(['node_modules', 'lib', 'dist', 'build', '.git', 'ios', 'android']);

function collectFiles(entry) {
  const st = statSync(entry);
  if (st.isFile()) return VALID_EXTS.has(extname(entry)) ? [entry] : [];
  const out = [];
  for (const name of readdirSync(entry)) {
    if (IGNORE_DIRS.has(name)) continue;
    const full = join(entry, name);
    const cst = statSync(full);
    if (cst.isDirectory()) out.push(...collectFiles(full));
    else if (VALID_EXTS.has(extname(full))) out.push(full);
  }
  return out;
}

const files = collectFiles(rootDir);
let totalLists = 0;
let compiledLists = 0;

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  if (!src.includes('NitroList')) continue;
  const reports = [];
  try {
    transformSync(src, {
      filename: file,
      babelrc: false,
      configFile: false,
      parserOpts: {plugins: ['jsx', 'typescript']},
      plugins: [
        [
          nitroListBabelPlugin,
          {
            autoIslands,
            onReport: (r) => reports.push(r),
          },
        ],
      ],
    });
  } catch {
    continue;
  }
  for (const r of reports) {
    totalLists++;
    const rel = relative(process.cwd(), file);
    if (r.compiled) {
      compiledLists++;
      const islands = r.islandIds?.length ? ` | islands: [${r.islandIds.join(', ')}]` : '';
      console.log(
        `  [COMPILED] ${rel} (templates: ${r.templateKeys?.join(',')}, fields: ${r.fieldCount}${islands})`,
      );
    } else {
      console.log(`  [BAILOUT]  ${rel} -> ${r.reason}`);
      if (r.hint) console.log(`             Hint: ${r.hint}`);
    }
  }
}

const pct = totalLists > 0 ? ((compiledLists / totalLists) * 100).toFixed(1) : '100.0';
console.log(`\nNitroList Babel Coverage: ${compiledLists}/${totalLists} lists compiled natively (${pct}%).`);
