// Clean-room check: compares Bungee's own files with the projects kept for
// study in ./references/ and says whether anything in Bungee was taken from them.
//
//   node scripts/clean-room-check.mjs [--refs <name,name>]      (npm run clean-room)
//
// Five comparisons, each against every reference project:
// 1. Code runs. Code is read as tokens with comments dropped. Names become one
//    placeholder (language keywords stay), so a copy with renamed variables
//    still matches. For each Bungee file it counts shared non-trivial lines and
//    shared token runs (k-gram fingerprints picked by winnowing, as MOSS does).
// 2. Names. Bungee's identifiers of two or more words are looked up in the
//    references' code. Names that Bungee's own dependencies declare (their
//    .d.ts files) and Apple framework names are API, not anyone's own choice.
// 3. Comments and 4. wording. Bungee's comments, string literals, HTML text and
//    test data of 25 characters or more are looked for, case and spacing
//    ignored, in every text file of the references.
// 5. Files. Every file Bungee keeps, icons included, is compared by SHA-256
//    with every reference file of the same size.
//
// A match that passes a threshold is either listed in REVIEWED below with the
// reason it is expected, or it is a concern. Writes docs/clean-room-report.md
// (its human review section is kept) and test-results/clean-room.json. Exits 0
// when every match that passes a threshold is reviewed as expected, 1 when any
// is a concern, 2 when the check itself fails. --refs compares with only the
// named projects and writes the JSON only.
// The references are only read: nothing in them is installed, built or run.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.on('uncaughtException', (e) => {
  console.error(e);
  process.exit(2);
});

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const refRoot = join(root, 'references');
const reportPath = join(root, 'docs', 'clean-room-report.md');
const jsonPath = join(root, 'test-results', 'clean-room.json');
const started = Date.now();
const args = process.argv.slice(2);
const onlyRefs = args.includes('--refs') ? new Set((args[args.indexOf('--refs') + 1] ?? '').split(',').filter(Boolean)) : null;

// ---------------------------------------------------------------------------
// Settings. The report explains each one.

const K = 20; // tokens in a k-gram
const W = 10; // winnowing window: any shared run of K + W - 1 = 29 tokens leaves at least one fingerprint
const MIN_KINDS = 7; // a k-gram with fewer different tokens is filler (a list, a table of strings) and is not compared
const COMMON = 5; // found in this many reference projects or more: a common idiom, not anyone's own code
const MIN_LINE_TOKENS = 8; // shorter lines are too generic to count
const OCC_CAP = 64; // a k-gram found this often inside Bungee is a repeated pattern; it does not extend runs
const WORDING_MIN = 25; // characters before a string counts as wording
const MAX_BYTES = 1 << 20; // larger reference files are data or generated
const MAX_LINE = 1000; // a code file with a longer line is minified
const NAME_MIN = 8; // characters before an identifier of two or more words is distinctive

// A Bungee file is flagged when it passes any of these. Copying shows up against
// one reference file, so the share, line and name rules count what one file shares.
const FLAG = {
  verbatimRun: 60, // tokens shared exactly, names and literals included
  structureRun: 150, // tokens shared once names are replaced
  oneFileShare: 0.25, // part of the file's fingerprints found in one reference file, uncommon ones only...
  oneFileMin: 15, // ...when that is at least this many fingerprints
  oneFileLines: 10, // non-trivial lines found exactly in one reference file, each in fewer than COMMON projects
  oneFileNames: 10, // distinctive names found in one reference file, each in fewer than COMMON projects
};
// A comment or wording match is flagged when it is this long and found in fewer than COMMON projects.
const FLAG_WORDING = 60;
// Any Bungee file identical to a reference file is flagged.

// Reviewed passages that are a published algorithm or the language's own data,
// where any correct version reads the same. Each runs from the first line that
// matches `from` to the next line that matches `to`. Its tokens, lines and
// wording are left out of the comparison and the report lists it, with a
// warning when the lines are no longer found.
const KNOWN = [
  { file: 'packages/core/test/files.test.ts', from: /0x6d2b79f5/, to: /4294967296/, why: 'mulberry32, a published public-domain random number generator; its constants and steps are the algorithm' },
  { file: 'packages/core/test/snapback.test.ts', from: /0x6d2b79f5/, to: /4294967296/, why: 'mulberry32, a published public-domain random number generator; its constants and steps are the algorithm' },
  { file: 'scripts/clean-room-check.mjs', from: /^const KEYWORDS = \{/, to: /^\};/, why: "this check's lists of language keywords" },
];

// Matches that pass a threshold and were looked at by eye. kind is 'code',
// 'names', 'text' or 'file'; file, ref and text narrow the match (ref is
// 'project/path', text is the folded Bungee text). verdict 'expected' gives the
// reason; verdict 'concern' keeps the run failing. A match not listed here is a
// concern until someone reviews it. An entry that no longer matches is reported.
// The one match found so far was the prompt's rule about screen text, which
// added two words to the brief's sentence, as one reference does. It now uses
// the brief's sentence as written (2026-12-20), so nothing needs reviewing.
const REVIEWED = [];

// ---------------------------------------------------------------------------
// Which files

const OWN_DIRS = /^(packages\/[^/]+\/(src|test)|apps\/desktop\/(src|test|native)|scripts|npm)\//;
const OWN_EXT = new Set(['ts', 'mjs', 'cjs', 'js', 'swift', 'html', 'css', 'py']);
const OWN_SKIP = /(^|\/)(node_modules|dist|build|out|bin|\.build)\//;
// Test data (recorded model replies, transcripts) is searched for wording only.
const DATA_DIRS = /^(packages\/[^/]+|apps\/desktop)\/test\//;
const DATA_EXT = new Set(['json', 'sse', 'ndjson']);

const FAMILY = {
  ts: 'js', tsx: 'js', js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
  py: 'py', swift: 'swift', rs: 'rust', go: 'go',
  c: 'c', cc: 'c', cpp: 'c', cxx: 'c', h: 'c', hpp: 'c', m: 'c', mm: 'c',
  cs: 'cs', java: 'java', kt: 'kotlin', html: 'html', css: 'css', sh: 'sh', ps1: 'ps1',
};
const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'vendor', 'vendors', 'third_party', 'third-party', 'bower_components',
  '.venv', 'venv', '__pycache__', 'site-packages', 'target', '.next', 'coverage', 'Pods', 'DerivedData', '.build',
]);
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'Cargo.lock',
  'poetry.lock', 'uv.lock', 'Pipfile.lock', 'Gemfile.lock', 'composer.lock', 'go.sum', 'Package.resolved', 'flake.lock',
]);
const BINARY_EXT = new Set(
  ('png jpg jpeg gif webp ico icns bmp tif tiff psd svg pdf zip gz tgz bz2 xz 7z rar jar war whl egg so dylib dll exe bin o a lib ' +
    'obj class pyc pyo wasm mp3 mp4 m4a wav ogg flac webm mov avi mkv ttf otf woff woff2 eot db sqlite sqlite3 npy npz pt pth ' +
    'onnx gguf safetensors ckpt h5 pkl pickle parquet arrow mlmodel tflite dmg pkg iso img car nib lockb').split(' '),
);

const ext = (p) => {
  const b = p.slice(p.lastIndexOf('/') + 1);
  const d = b.lastIndexOf('.');
  return d > 0 ? b.slice(d + 1).toLowerCase() : '';
};

// The file hash comparison also looks inside the skipped folders (Electron apps
// keep their icons in build/), apart from these.
const HASH_SKIP = new Set(['.git', 'node_modules']);
// Standard licence texts (MIT, Apache...) are public legal text that every project ships.
const LICENCE_FILE = /(^|\/)(licen[cs]e|copying|notice|unlicense)[^/]*$|\/licen[cs]es\/|(^|\/)third[-_]?party[-_]?notices[^/]*$/i;
// Environment files may hold someone's keys: never opened.
const ENV_FILE = /^\.env(\..*)?$/;
// Apple framework names (AXUIElementCopyAttributeValue, kCGWindowOwnerName, NSWorkspace...).
const APPLE = /^k?(AX|CG|CF|NS|AV|SC|UT|IOHID|CA|CT|TIS|UC|LS|HI)([A-Z][a-z]|UI[A-Z])|^kVK_/;

/** Every file under dir, folders in `skip` and symbolic links left out. */
function walk(dir, out, skip) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue; // never follow a link out of the folder
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!skip.has(e.name)) walk(p, out, skip);
    } else if (e.isFile()) out.push(p);
  }
  return out;
}

/** The commit a reference clone is at, read from its .git folder without running anything in it. */
function headCommit(repo) {
  const gitDir = join(repo, '.git');
  try {
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 7);
    const ref = head.slice(5);
    if (!/^refs\/[\w./-]+$/.test(ref) || ref.includes('..')) return '?';
    if (existsSync(join(gitDir, ref))) return readFileSync(join(gitDir, ref), 'utf8').trim().slice(0, 7);
    const line = readFileSync(join(gitDir, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + ref));
    return line ? line.slice(0, 7) : '?';
  } catch {
    return '?';
  }
}

// ---------------------------------------------------------------------------
// Tokens

const PUNCT = 0, KEY = 1, NAME = 2, NUM = 3, STR = 4, TPL = 5, RE = 6;

const kw = (s) => new Set(s.split(' '));
const KEYWORDS = {
  js: kw(
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if ' +
      'import in instanceof new null return super switch this throw true try typeof var void while with yield let static ' +
      'implements interface package private protected public await async of get set as type declare readonly keyof namespace ' +
      'abstract any unknown never undefined number string boolean symbol bigint object satisfies infer is asserts from',
  ),
  py: kw(
    'False None True and as assert async await break class continue def del elif else except finally for from global if ' +
      'import in is lambda nonlocal not or pass raise return try while with yield self cls match case int str float bool ' +
      'list dict tuple set bytes len range print isinstance',
  ),
  swift: kw(
    'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private ' +
      'protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough ' +
      'for guard if in repeat return switch where while as Any catch false is nil super self Self throw throws true try ' +
      'async await actor some any weak unowned lazy final override mutating convenience required optional get set willSet ' +
      'didSet Int Int32 Int64 UInt32 String Bool Double Float CGFloat Void',
  ),
  rust: kw(
    'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut ' +
      'pub ref return self Self static struct super trait true type unsafe use where while Some None Ok Err i8 i16 i32 i64 ' +
      'u8 u16 u32 u64 usize isize f32 f64 bool char str String Vec Option Result Box',
  ),
  go: kw(
    'break case chan const continue default defer else fallthrough for func go goto if import interface map package range ' +
      'return select struct switch type var nil true false iota string int int32 int64 uint8 uint32 uint64 error bool byte ' +
      'rune float64 make len append',
  ),
  c: kw(
    'auto break case char const continue default do double else enum extern float for goto if inline int long register ' +
      'restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false ' +
      'nullptr NULL class namespace template typename public private protected virtual override final new delete this ' +
      'operator using try catch throw static_cast dynamic_cast reinterpret_cast const_cast constexpr noexcept explicit ' +
      'friend mutable std size_t uint8_t uint32_t int32_t int64_t include define ifdef ifndef endif pragma elif undef self ' +
      'super nil YES NO id instancetype interface implementation end property synthesize selector protocol',
  ),
  cs: kw(
    'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else ' +
      'enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock ' +
      'long namespace new null object operator out override params private protected public readonly ref return sbyte sealed ' +
      'short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort ' +
      'using virtual void volatile while var async await get set value yield partial',
  ),
  java: kw(
    'abstract assert boolean break byte case catch char class const continue default do double else enum extends final ' +
      'finally float for goto if implements import instanceof int interface long native new package private protected ' +
      'public return short static strictfp super switch synchronized this throw throws transient try void volatile while ' +
      'true false null var String',
  ),
  kotlin: kw(
    'as break class continue do else false for fun if in interface is null object package return super this throw true try ' +
      'typealias typeof val var when while by catch constructor finally get import init set where abstract annotation ' +
      'companion const data enum external final infix inline inner internal lateinit open operator out override private ' +
      'protected public sealed suspend vararg it String Int Long Boolean Unit',
  ),
  sh: kw(
    'if then else elif fi case esac for select while until do done in function time echo printf export local return exit ' +
      'set unset read shift source alias declare readonly cd test true false eval exec trap wait',
  ),
  ps1: kw(
    'begin break catch class continue data define do dynamicparam else elseif end exit filter finally for foreach from ' +
      'function if in param process return switch throw trap try until using var while workflow $true $false $null',
  ),
  html: new Set(),
  css: new Set(),
};
const SLASH = new Set(['js', 'swift', 'rust', 'go', 'c', 'cs', 'java', 'kotlin', 'html']); // // and /* */ comments
const HASH = new Set(['py', 'sh', 'ps1']); // # comments
const CHAR_QUOTE = new Set(['rust', 'c', 'cs', 'java', 'kotlin', 'go']); // ' starts a character literal
const MULTI_QUOTE = new Set(['sh', 'ps1']); // ordinary quotes may run over lines
const TRIPLE = new Set(['py', 'swift', 'kotlin', 'java', 'cs']); // """ strings
const KEEP_NAMES = new Set(['css', 'html']); // names here are the language's own vocabulary: kept as they are
const REGEX_AFTER = kw('return typeof case do else in of new delete void throw instanceof yield await');

const OP_CHAR = new Uint8Array(128);
for (const ch of '=!<>&|?.:+-*/%^') OP_CHAR[ch.charCodeAt(0)] = 1;
const OPS3 = new Set(['>>>', '===', '!==', '**=', '<<=', '>>=', '...', '&&=', '||=', '??=']);
const OPS2 = new Set(['=>', '->', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**', '::', '..', ':=']);

const isDigit = (c) => c >= 48 && c <= 57;
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c >= 192;
const isNameStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c >= 128;
const isNamePart = (c) => isNameStart(c) || isDigit(c);
const isShellSep = (c) => c === 32 || c === 9 || c === 10 || c === 59 || c === 40 || c === 124 || c === 38;

function fnv(s, a, b, lower = false) {
  let h = 0x811c9dc5;
  for (let i = a; i < b; i++) {
    let c = s.charCodeAt(i);
    if (lower && c >= 65 && c <= 90) c |= 32;
    h = Math.imul(h ^ c, 0x01000193);
  }
  return h >>> 0;
}
const H_NAME = fnv('I', 0, 1), H_NUM = fnv('N', 0, 1), H_STR = fnv('S', 0, 1);

// One shared set of token arrays, grown as needed: reference files are tokenised one at a time.
let cap = 0;
let tRaw, tNorm, tLine, tKind, tStart, tEnd;
function ensure(size) {
  if (size <= cap) return;
  cap = Math.max(size, cap * 2, 1 << 16);
  tRaw = new Uint32Array(cap);
  tNorm = new Uint32Array(cap);
  tLine = new Int32Array(cap);
  tKind = new Uint8Array(cap);
  tStart = new Int32Array(cap);
  tEnd = new Int32Array(cap);
}

/**
 * Splits source text into tokens: names, keywords, numbers, strings and punctuation, comments dropped.
 * Each token gets a hash of its text (raw) and of its normalised form (norm): names become one
 * placeholder, numbers another, strings a third. Returns the token count. When `notes` is an
 * array, each comment's start, end and line are pushed to it.
 */
function tokenize(s, fam, notes = null) {
  const len = s.length;
  ensure(len + 2);
  const words = KEYWORDS[fam];
  const slash = SLASH.has(fam), hashes = HASH.has(fam), charQ = CHAR_QUOTE.has(fam), multiQ = MULTI_QUOTE.has(fam);
  const triple = TRIPLE.has(fam), keep = KEEP_NAMES.has(fam);
  const js = fam === 'js', ps = fam === 'ps1', sh = fam === 'sh', html = fam === 'html', css = fam === 'css';
  const tpl = []; // open template interpolations: brace depth of each
  let n = 0, ln = 1, i = 0, prevKind = -1, prevCode = 0, prevWord = '';
  const emit = (kind, a, b, raw, norm, line) => {
    tKind[n] = kind;
    tStart[n] = a;
    tEnd[n] = b;
    tRaw[n] = raw;
    tNorm[n] = norm;
    tLine[n] = line;
    n++;
    prevKind = kind;
  };
  const newlines = (a, b) => {
    let c = 0;
    for (let q = s.indexOf('\n', a); q >= 0 && q < b; q = s.indexOf('\n', q + 1)) c++;
    return c;
  };
  const skipTo = (from, end) => {
    const e = s.indexOf(end, from);
    const stop = e < 0 ? len : e + end.length;
    ln += newlines(i, stop);
    return stop;
  };
  const lineEnd = (from) => {
    const e = s.indexOf('\n', from);
    return e < 0 ? len : e;
  };
  // Template literal text from j up to the closing backtick or the next ${.
  const template = (j) => {
    const a = j, line = ln;
    while (j < len) {
      const ch = s.charCodeAt(j);
      if (ch === 92) {
        if (s.charCodeAt(j + 1) === 10) ln++;
        j += 2;
        continue;
      }
      if (ch === 96) {
        emit(TPL, a, j, fnv(s, a, j), H_STR, line);
        return j + 1;
      }
      if (ch === 36 && s.charCodeAt(j + 1) === 123) {
        emit(TPL, a, j, fnv(s, a, j), H_STR, line);
        tpl.push(0);
        return j + 2;
      }
      if (ch === 10) ln++;
      j++;
    }
    emit(TPL, a, len, fnv(s, a, len), H_STR, line);
    return len;
  };

  if (s.startsWith('#!')) i = lineEnd(0);
  while (i < len) {
    const c = s.charCodeAt(i);
    if (c === 10) {
      ln++;
      i++;
      continue;
    }
    if (c <= 32 || c === 0xa0 || c === 0xfeff) {
      i++;
      continue;
    }
    const d = s.charCodeAt(i + 1);

    // Comments
    let stop = -1;
    const at = i, atLine = ln;
    if (c === 47 && d === 42 && (slash || css)) stop = skipTo(i + 2, '*/');
    else if (c === 47 && d === 47 && slash) stop = lineEnd(i);
    else if (c === 35 && hashes && (!sh || i === 0 || isShellSep(s.charCodeAt(i - 1)))) stop = lineEnd(i);
    else if (c === 60 && d === 35 && ps) stop = skipTo(i + 2, '#>');
    else if (c === 60 && html && s.startsWith('!--', i + 1)) stop = skipTo(i + 4, '-->');
    if (stop >= 0) {
      if (notes) notes.push(at, stop, atLine);
      i = stop;
      continue;
    }

    // Template literals (JavaScript, TypeScript)
    if (js && c === 96) {
      i = template(i + 1);
      continue;
    }
    if (js && c === 125 && tpl.length) {
      if (tpl[tpl.length - 1] === 0) {
        tpl.pop();
        i = template(i + 1);
        continue;
      }
      tpl[tpl.length - 1]--;
    } else if (js && c === 123 && tpl.length) tpl[tpl.length - 1]++;

    // Strings
    if (c === 34 || c === 39 || c === 96) {
      if (c === 39 && charQ) {
        let e = -1;
        if (d === 92) {
          const q = s.indexOf("'", i + 3);
          if (q > 0 && q - i <= 12) e = q + 1;
        } else if (s.charCodeAt(i + 2) === 39) e = i + 3;
        else if (d >= 0xd800 && d <= 0xdbff && s.charCodeAt(i + 3) === 39) e = i + 4;
        if (e > 0) {
          emit(STR, i, e, fnv(s, i + 1, e - 1), H_STR, ln);
          i = e;
        } else {
          emit(PUNCT, i, i + 1, 39, 39, ln); // a Rust lifetime or a label
          prevCode = 39;
          i++;
        }
        continue;
      }
      const a = i, line = ln;
      if (triple && c !== 96 && d === c && s.charCodeAt(i + 2) === c) {
        const e = s.indexOf(c === 34 ? '"""' : "'''", i + 3);
        const stop = e < 0 ? len : e + 3;
        ln += newlines(i, stop);
        emit(STR, a, stop, fnv(s, a + 3, Math.max(a + 3, stop - 3)), H_STR, line);
        i = stop;
        continue;
      }
      const multi = multiQ || c === 96;
      let j = i + 1, closed = false;
      while (j < len) {
        const ch = s.charCodeAt(j);
        if (ch === 92) {
          if (s.charCodeAt(j + 1) === 10) ln++;
          j += 2;
          continue;
        }
        if (ch === c) {
          closed = true;
          j++;
          break;
        }
        if (ch === 10) {
          if (!multi) break; // an unclosed quote ends at the line's end
          ln++;
        }
        j++;
      }
      if (j > len) j = len;
      emit(STR, a, j, fnv(s, a + 1, closed ? j - 1 : j), H_STR, line);
      i = j;
      continue;
    }

    // Numbers
    if (isDigit(c) || (c === 46 && isDigit(d))) {
      const hex = c === 48 && (d === 120 || d === 88);
      let j = i + 1;
      while (j < len) {
        const ch = s.charCodeAt(j);
        if (isDigit(ch) || (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95) j++;
        else if (ch === 46 && isDigit(s.charCodeAt(j + 1))) j++;
        else if ((ch === 43 || ch === 45) && !hex && !css && (s.charCodeAt(j - 1) | 32) === 101) j++;
        else break;
      }
      emit(NUM, i, j, fnv(s, i, j), H_NUM, ln);
      i = j;
      continue;
    }

    // Names and keywords
    if (isNameStart(c) || (css && c === 45 && (isNameStart(d) || d === 45))) {
      let j = i + 1;
      while (j < len) {
        const ch = s.charCodeAt(j);
        if (isNamePart(ch) || (keep && ch === 45) || (html && ch === 39 && isLetter(s.charCodeAt(j + 1)))) j++;
        else break;
      }
      const next = s.charCodeAt(j);
      if (!js && j - i <= 2 && (next === 34 || next === 39)) {
        i = j; // a string prefix: r"..", b'..', f"..", u8"..", $".."
        continue;
      }
      if (keep) {
        const h = fnv(s, i, j, true);
        emit(NAME, i, j, h, h, ln);
      } else {
        const word = ps ? s.slice(i, j).toLowerCase() : s.slice(i, j);
        if (words.has(word)) {
          const h = fnv(word, 0, word.length);
          emit(KEY, i, j, h, h, ln);
          prevWord = word;
        } else emit(NAME, i, j, fnv(s, i, j), H_NAME, ln);
      }
      i = j;
      continue;
    }

    // Regular expression literals (JavaScript, TypeScript)
    if (js && c === 47 && (prevKind === -1 || (prevKind === PUNCT && prevCode !== 41 && prevCode !== 93 && prevCode !== 125) || (prevKind === KEY && REGEX_AFTER.has(prevWord)))) {
      let j = i + 1, cls = false, ok = false;
      while (j < len) {
        const ch = s.charCodeAt(j);
        if (ch === 92) {
          j += 2;
          continue;
        }
        if (ch === 10) break;
        if (ch === 91) cls = true;
        else if (ch === 93) cls = false;
        else if (ch === 47 && !cls) {
          ok = true;
          j++;
          break;
        }
        j++;
      }
      if (ok) {
        while (j < len && isNamePart(s.charCodeAt(j))) j++;
        emit(RE, i, j, fnv(s, i, j), H_STR, ln);
        i = j;
        continue;
      }
    }

    // Punctuation and operators
    let j = i + 1;
    if (c < 128 && d < 128 && OP_CHAR[c] && OP_CHAR[d]) {
      if (OPS3.has(s.slice(i, i + 3))) j = i + 3;
      else if (OPS2.has(s.slice(i, i + 2))) j = i + 2;
    }
    const h = fnv(s, i, j);
    emit(PUNCT, i, j, h, h, ln);
    prevCode = s.charCodeAt(j - 1);
    i = j;
  }
  return n;
}

// ---------------------------------------------------------------------------
// K-grams, lines and fingerprints

// Two polynomial hashes under 2^26 each, joined into one exact 52-bit number.
const P1 = 67108859, P2 = 67108837, B1 = 1000003, B2 = 999983, SHIFT = 67108864;
let POW1 = 1, POW2 = 1;
for (let q = 0; q < K - 1; q++) {
  POW1 = (POW1 * B1) % P1;
  POW2 = (POW2 * B2) % P2;
}

/** Writes the hash of every run of K token hashes in hs[0..n) to out. */
function roll(hs, n, out) {
  let a = 0, b = 0;
  for (let t = 0; t < n; t++) {
    if (t >= K) {
      const o = hs[t - K];
      a = (a - (((o % P1) * POW1) % P1) + P1) % P1;
      b = (b - (((o % P2) * POW2) % P2) + P2) % P2;
    }
    const v = hs[t];
    a = (a * B1 + (v % P1)) % P1;
    b = (b * B2 + (v % P2)) % P2;
    if (t >= K - 1) out[t - K + 1] = a * SHIFT + b;
  }
}

/** Marks the k-grams with at least MIN_KINDS different normalised tokens. */
const kindCount = new Uint16Array(4096);
function informative(n, out) {
  let distinct = 0;
  for (let t = 0; t < n; t++) {
    if (kindCount[tNorm[t] & 4095]++ === 0) distinct++;
    if (t >= K && --kindCount[tNorm[t - K] & 4095] === 0) distinct--;
    if (t >= K - 1) out[t - K + 1] = distinct >= MIN_KINDS ? 1 : 0;
  }
  for (let t = Math.max(0, n - K); t < n; t++) kindCount[tNorm[t] & 4095] = 0;
}

/** Calls back once per source line that has tokens, with its exact and normalised hashes. */
function eachLine(n, cb) {
  let t = 0;
  while (t < n) {
    const line = tLine[t], first = t;
    let a1 = 0, a2 = 0, b1 = 0, b2 = 0;
    while (t < n && tLine[t] === line) {
      const r = tRaw[t], m = tNorm[t];
      a1 = (a1 * B1 + (r % P1)) % P1;
      a2 = (a2 * B2 + (r % P2)) % P2;
      b1 = (b1 * B1 + (m % P1)) % P1;
      b2 = (b2 * B2 + (m % P2)) % P2;
      t++;
    }
    cb(line, a1 * SHIFT + a2, b1 * SHIFT + b2, first, t);
  }
}

const IMPORTISH = kw('import from package using use include require module library extern');

/** Lines that would match anywhere: short ones, punctuation only, imports and includes. */
function trivialLine(s, a, b) {
  if (b - a < MIN_LINE_TOKENS) return true;
  let content = false, from = false, req = false;
  for (let t = a; t < b; t++) {
    if (tKind[t] >= NAME) content = true;
    if (tKind[t] <= NAME) {
      const w = s.slice(tStart[t], tEnd[t]);
      if (w === 'from') from = true;
      if (w === 'require') req = true;
    }
  }
  if (!content) return true;
  const first = s.slice(tStart[a], tEnd[a]);
  if (IMPORTISH.has(first) || first === '#' || first === '@') return true;
  if (first === 'export' && from) return true;
  return req && b - a <= 12;
}

/** Robust winnowing (Schleimer, Wilkerson, Aiken 2003): the rightmost smallest hash of each window of W. */
function winnow(kg, m) {
  const picked = [];
  if (m === 0) return picked;
  let last = -1;
  for (let s = 0; s + W <= Math.max(m, W); s++) {
    let best = -1;
    for (let p = s; p < Math.min(s + W, m); p++) if (best < 0 || kg[p] <= kg[best]) best = p;
    if (best !== last) picked.push(best);
    last = best;
  }
  return picked;
}

// ---------------------------------------------------------------------------
// Bungee's files

const gitText = (a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
const ownCommit = gitText(['rev-parse', '--short', 'HEAD']);
const ownDirty = gitText(['status', '--porcelain']).length > 0;
// Every file git sees in the project: tracked ones and new ones, ignored ones left out.
const projectFiles = gitText(['ls-files', '-co', '--exclude-standard'])
  .split('\n')
  .filter((f) => f && !f.startsWith('references/') && existsSync(join(root, f)))
  .sort();
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const ownFiles = projectFiles.filter((f) => OWN_DIRS.test(f) && OWN_EXT.has(ext(f)) && !OWN_SKIP.test(f));
const dataFiles = projectFiles.filter((f) => DATA_DIRS.test(f) && DATA_EXT.has(ext(f)) && !OWN_SKIP.test(f));

const makeIndex = () => ({ map: new Map(), occ: [] });
const NG = makeIndex(); // normalised k-grams
const VG = makeIndex(); // verbatim k-grams
const XL = makeIndex(); // exact lines
const NL = makeIndex(); // normalised lines
function addOcc(ix, key, code) {
  let id = ix.map.get(key);
  if (id === undefined) {
    id = ix.occ.length;
    ix.map.set(key, id);
    ix.occ.push([]);
  }
  ix.occ[id].push(code);
  return id;
}

/** Marks the lines of the reviewed passages in one Bungee file. */
const known = KNOWN.map((k) => ({ ...k, lines: null }));
function knownLines(rel, text) {
  const all = text.split('\n');
  const mask = new Uint8Array(all.length + 2);
  for (const k of known) {
    if (k.file !== rel) continue;
    const a = all.findIndex((l) => k.from.test(l));
    const b = a < 0 ? -1 : all.findIndex((l, i) => i >= a && k.to.test(l));
    if (b < 0) continue;
    k.lines = [a + 1, b + 1];
    mask.fill(1, a + 1, b + 2);
  }
  return mask;
}

// Distinctive names: two or more words (camelCase, snake_case, kebab-case) and NAME_MIN characters or more.
const NAME_SHAPE = /^[A-Za-z_$][\w$]*$|^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;
const wordsOf = (w) =>
  w
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
const distinctive = (w) => w.length >= NAME_MIN && wordsOf(w).length >= 2;
const names = [];
const nameIds = new Map(); // text -> name id
const nameByHash = new Map(); // raw token hash -> name ids
function addName(text, bf, where) {
  let id = nameIds.get(text);
  if (id === undefined) {
    id = names.length;
    nameIds.set(text, id);
    names.push({ text, where, owners: [], library: false, apple: APPLE.test(text), repos: 0, lastRepo: -1, lastFile: -1, files: 0, examples: [] });
    const h = fnv(text, 0, text.length);
    const list = nameByHash.get(h);
    if (list) list.push(id);
    else nameByHash.set(h, [id]);
  }
  const nm = names[id];
  if (nm.owners[nm.owners.length - 1] !== bf) nm.owners.push(bf);
  return id;
}
/** The text of a name token, or of a string token without its quotes. */
const tokenText = (s, kind, a, b) => (kind === STR ? s.slice(a + 1, b - 1) : s.slice(a, b));

const own = [];
let ownTokens = 0, ownLines = 0;
for (const rel of ownFiles) {
  const text = readFileSync(join(root, rel), 'utf8');
  const fam = FAMILY[ext(rel)];
  const notes = [];
  const n = tokenize(text, fam, notes);
  const m = Math.max(0, n - K + 1);
  const f = {
    rel, fam, text, n, m, bf: own.length, masked: knownLines(rel, text), notes,
    raw: tRaw.slice(0, n), norm: tNorm.slice(0, n), line: tLine.slice(0, n), kind: tKind.slice(0, n), start: tStart.slice(0, n), end: tEnd.slice(0, n),
    kgN: new Float64Array(m), kgV: new Float64Array(m), info: new Uint8Array(m), fps: [], lines: [], names: new Set(),
  };
  roll(tNorm, n, f.kgN);
  roll(tRaw, n, f.kgV);
  informative(n, f.info);
  // A k-gram that touches a reviewed passage is not compared.
  for (let t = 0, last = -K; t < n; t++) {
    if (f.masked[f.line[t]]) last = t;
    if (t >= K - 1 && last > t - K) f.info[t - K + 1] = 0;
  }
  if (f.bf >= 2048 || n >= 1 << 20) throw new Error(`too many files or tokens for the position codes: ${rel}`);
  for (let p = 0; p < m; p++) {
    if (!f.info[p]) continue;
    const code = f.bf * 1048576 + p;
    addOcc(NG, f.kgN[p], code);
    addOcc(VG, f.kgV[p], code);
  }
  const fps = new Set();
  for (const p of winnow(f.kgN, m)) if (f.info[p]) fps.add(NG.map.get(f.kgN[p]));
  f.fps = [...fps];
  eachLine(n, (line, exact, norm, a, b) => {
    if (f.masked[line] || trivialLine(text, a, b)) return;
    f.lines.push({ line, x: addOcc(XL, exact, f.bf * 1048576 + line), nl: addOcc(NL, norm, f.bf * 1048576 + line) });
  });
  // Names in code, and strings shaped like a name (event names, keys, tool names). CSS names are the language's own.
  if (fam !== 'css')
    for (let t = 0; t < n; t++) {
      const k = f.kind[t];
      if ((k !== NAME && k !== STR) || (k === NAME && KEEP_NAMES.has(fam)) || f.masked[f.line[t]]) continue;
      const w = tokenText(text, k, f.start[t], f.end[t]);
      if (NAME_SHAPE.test(w) && distinctive(w)) f.names.add(addName(w, f.bf, `${rel}:${f.line[t]}`));
    }
  ownTokens += n;
  ownLines += text.split('\n').length;
  own.push(f);
}

for (const ix of [NG, VG, XL, NL]) {
  const size = ix.occ.length;
  ix.repos = new Uint8Array(size);
  ix.lastRepo = new Int32Array(size).fill(-1);
  ix.lastFile = new Int32Array(size).fill(-1);
}
const isFp = new Uint8Array(NG.occ.length);
const fpOwners = new Array(NG.occ.length);
for (const f of own)
  for (const id of f.fps) {
    isFp[id] = 1;
    (fpOwners[id] ??= []).push(f.bf);
  }

// Names that Bungee's own dependencies declare (Node, the DOM, Electron, the test tools...) are their API.
let libraryFiles = 0;
for (const p of walk(join(root, 'node_modules'), [], new Set(['.git']))) {
  if (!/\.d\.[cm]?ts$/.test(p)) continue;
  const text = readFileSync(p, 'utf8');
  libraryFiles++;
  const n = tokenize(text, 'js');
  for (let t = 0; t < n; t++) {
    const k = tKind[t];
    if (k !== NAME && k !== STR) continue;
    const ids = nameByHash.get(tRaw[t]);
    if (!ids) continue;
    const w = tokenText(text, k, tStart[t], tEnd[t]);
    for (const id of ids) if (names[id].text === w) names[id].library = true;
  }
}

// ---------------------------------------------------------------------------
// Bungee's wording: comments, string literals, template text, HTML text and test data

const decode = (t) =>
  t.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e.length > 1) return String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ''), 16));
    if (e[0] === 'x' && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
    return e === 'n' || e === 'r' || e === 't' ? ' ' : e === '\n' ? '' : e;
  });
/** Case and spacing folded the same way on both sides; escapes written out in source count as spaces. */
const fold = (t) =>
  t
    .toLowerCase()
    .replace(/\\[nrt]/g, ' ')
    .replace(/\\(["'`])/g, '$1')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ');
// The comment marker at the start of a line, so a comment wrapped differently still matches.
const MARKER = /^[ \t]*(\/\*+!?|\/\/+!?|<!--|<#|#+!?|\*+(?!\/))[ \t]?/gm;
const MARKER_END = /\s*(\*+\/|-->|#>)\s*$/;
const clean = (t) => fold(t).trim().replace(/^([-*•]|\d+[.)])\s+/, '').replace(/^[\s.,;:!?)\]]+/, '');
const isWording = (t) => {
  if (t.length < WORDING_MIN || !t.includes(' ')) return false;
  if ((t.match(/[a-zÀ-ɏ]{2,}/g) ?? []).length < 4) return false;
  return (t.match(/[a-zÀ-ɏ]/g) ?? []).length >= t.length * 0.5;
};

const units = [];
const unitByText = new Map();
/** `source` is comment, string, html or data. */
function addWording(piece, rel, line, source) {
  const whole = clean(piece);
  const parts = isWording(whole) ? [whole] : [];
  if (whole.length > 80) for (const s of whole.split(/(?<=[.!?])\s+/)) if (s !== whole && isWording(s)) parts.push(s);
  for (const text of parts) {
    let u = unitByText.get(text);
    if (!u) {
      u = { text, where: [], sources: new Set(), repos: new Set(), files: 0, examples: [], lastFile: -1, licence: false };
      unitByText.set(text, u);
      units.push(u);
    }
    u.sources.add(source);
    const at = `${rel}:${line}`;
    if (u.where.length < 5 && !u.where.includes(at)) u.where.push(at);
  }
}
/** The text of a string or template token, line by line, escapes written out. */
function literalWording(s, kind, a, b, line, rel, source) {
  if (kind === STR) {
    const q = s[a];
    a++;
    if (b - a >= 1 && s[b - 1] === q) b--;
  }
  s.slice(a, b)
    .split('\n')
    .forEach((physical, idx) => {
      for (const piece of decode(physical).split('\n')) addWording(piece, rel, line + idx, source);
    });
}
/** Each comment line, and each sentence of a comment that runs over several lines. */
function commentWording(f) {
  let rows = [], endLine = -2;
  const flush = () => {
    if (rows.length > 1) {
      let joined = '';
      const starts = [];
      for (const r of rows) {
        if (joined) joined += ' ';
        starts.push(joined.length);
        joined += r.text;
      }
      const cut = /(?<=[.!?])\s+/g;
      let from = 0;
      const spans = [];
      for (let m = cut.exec(joined); m; m = cut.exec(joined)) {
        spans.push([from, m.index]);
        from = m.index + m[0].length;
      }
      spans.push([from, joined.length]);
      for (const [x, y] of spans) {
        let r = 0;
        while (r + 1 < starts.length && starts[r + 1] <= x) r++;
        addWording(joined.slice(x, y), f.rel, rows[r].line, 'comment');
      }
    }
    rows = [];
  };
  for (let q = 0; q < f.notes.length; q += 3) {
    const a = f.notes[q], b = f.notes[q + 1], line = f.notes[q + 2];
    if (f.masked[line]) continue;
    const physical = f.text.slice(a, b).split('\n');
    if (line !== endLine + 1) flush();
    physical.forEach((p, idx) => {
      const t = p.replace(MARKER, '').replace(MARKER_END, '').trim();
      if (!t) return;
      addWording(t, f.rel, line + idx, 'comment');
      rows.push({ text: t, line: line + idx });
    });
    endLine = line + physical.length - 1;
  }
  flush();
}
let ownComments = 0;
for (const f of own) {
  ownComments += f.notes.length / 3;
  commentWording(f);
  for (let t = 0; t < f.n; t++) {
    const k = f.kind[t];
    if ((k !== STR && k !== TPL) || f.masked[f.line[t]]) continue;
    literalWording(f.text, k, f.start[t], f.end[t], f.line[t], f.rel, 'string');
  }
  if (f.fam === 'html') {
    const lines = f.text.split('\n');
    lines.forEach((l, idx) => {
      if (f.masked[idx + 1]) return;
      for (const piece of l.replace(/<[^>]*>/g, '\n').split('\n')) addWording(piece, f.rel, idx + 1, 'html');
    });
  }
}
for (const rel of dataFiles) {
  const text = readFileSync(join(root, rel), 'utf8');
  const n = tokenize(text, 'js');
  const strs = [];
  for (let t = 0; t < n; t++) if (tKind[t] === STR) strs.push([tStart[t], tEnd[t], tLine[t]]);
  for (const [a, b, line] of strs) literalWording(text, STR, a, b, line, rel, 'data');
}
const WL = 24; // characters hashed to find candidate wording matches
const WP = 2147483647, WB = 131;
let WPOW = 1;
for (let q = 0; q < WL - 1; q++) WPOW = (WPOW * WB) % WP;
const wordKeys = new Map();
const wordBloom = new Uint8Array(1 << 24);
for (let u = 0; u < units.length; u++) {
  let h = 0;
  for (let q = 0; q < WL; q++) h = (h * WB + units[u].text.charCodeAt(q)) % WP;
  (wordKeys.get(h) ?? wordKeys.set(h, []).get(h)).push(u);
  wordBloom[h & 0xffffff] = 1;
}

// ---------------------------------------------------------------------------
// Bungee's files by hash: every file git sees, lockfiles, licences and empty files left out

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ownBySize = new Map();
let hashedOwn = 0;
for (const rel of projectFiles) {
  const base = baseName(rel);
  if (LOCKFILES.has(base) || LICENCE_FILE.test(rel) || ENV_FILE.test(base)) continue;
  const path = join(root, rel);
  const st = statSync(path);
  if (!st.isFile() || st.size === 0) continue;
  hashedOwn++;
  const list = ownBySize.get(st.size) ?? ownBySize.set(st.size, []).get(st.size);
  list.push({ rel, hash: sha(readFileSync(path)) });
}

// ---------------------------------------------------------------------------
// The references

let fileNo = -1, repoNo = -1;
function seen(ix, id) {
  if (ix.lastFile[id] === fileNo) return false;
  ix.lastFile[id] = fileNo;
  if (ix.lastRepo[id] !== repoNo) {
    ix.lastRepo[id] = repoNo;
    ix.repos[id]++;
  }
  return true;
}

const emptyRun = () => ({ r: 0, file: -1, bEnd: 0, rEnd: 0 });
const nBest = own.map(emptyRun); // longest normalised run per Bungee file
const vBest = own.map(emptyRun); // longest verbatim run per Bungee file
const touchedN = new Set(), touchedV = new Set();
const pairFp = new Map(); // this reference file: Bungee file -> fingerprint ids shared
const pairsByOwn = own.map(() => []);
const pairLines = new Map(); // this reference file: Bungee file -> exact line ids shared
const linePairsByOwn = own.map(() => []);
const pairNames = new Map(); // this reference file: Bungee file -> name ids shared
const namePairsByOwn = own.map(() => []);
let runA = new Map(), runB = new Map();
let kgN = new Float64Array(0), kgV = new Float64Array(0), kgI = new Uint8Array(0);

/** Follows shared k-grams along each diagonal to find the longest run per Bungee file. */
function runs(ix, kg, m, best, touched, trackFp) {
  let prev = runA, cur = runB;
  prev.clear();
  cur.clear();
  for (let p = 0; p < m; p++) {
    const id = kgI[p] ? ix.map.get(kg[p]) : undefined;
    if (id === undefined) {
      if (prev.size) prev.clear();
      continue;
    }
    const first = seen(ix, id);
    if (trackFp && first && isFp[id])
      for (const bf of fpOwners[id]) {
        const list = pairFp.get(bf);
        if (list) list.push(id);
        else pairFp.set(bf, [id]);
      }
    const occ = ix.occ[id];
    if (occ.length <= OCC_CAP)
      for (let q = 0; q < occ.length; q++) {
        const code = occ[q];
        const r = (prev.get(code - 1) ?? 0) + 1;
        cur.set(code, r);
        const b = best[code >>> 20];
        if (r > b.r) {
          b.r = r;
          b.file = fileNo;
          b.bEnd = code & 0xfffff;
          b.rEnd = p;
          touched.add(code >>> 20);
        }
      }
    const t = prev;
    prev = cur;
    cur = t;
    cur.clear();
  }
  prev.clear();
  runA = prev;
  runB = cur;
}

/** Fills in line ranges and how many names and literals agree, for runs this reference file improved. */
function settleRuns(best, touched) {
  for (const bf of touched) {
    const b = best[bf];
    if (b.file !== fileNo) continue;
    const f = own[bf];
    const len = b.r + K - 1, bs = b.bEnd - b.r + 1, rs = b.rEnd - b.r + 1;
    let total = 0, same = 0;
    for (let j = 0; j < len; j++)
      if (f.kind[bs + j] >= NAME) {
        total++;
        if (f.raw[bs + j] === tRaw[rs + j]) same++;
      }
    Object.assign(b, { tokens: len, own: [f.line[bs], f.line[bs + len - 1]], ref: [tLine[rs], tLine[rs + len - 1]], agree: total ? same / total : 1 });
  }
  touched.clear();
}

/** Records, once per reference file, each of Bungee's distinctive names it contains. */
function compareNames(text, n, fam) {
  const keep = KEEP_NAMES.has(fam);
  for (let t = 0; t < n; t++) {
    const k = tKind[t];
    if (k !== STR && (k !== NAME || keep)) continue;
    const ids = nameByHash.get(tRaw[t]);
    if (!ids) continue;
    const w = tokenText(text, k, tStart[t], tEnd[t]);
    for (const id of ids) {
      const nm = names[id];
      if (nm.text !== w || nm.lastFile === fileNo) continue;
      nm.lastFile = fileNo;
      nm.files++;
      if (nm.lastRepo !== repoNo) {
        nm.lastRepo = repoNo;
        nm.repos++;
      }
      if (nm.examples.length < 3) nm.examples.push(`${refFiles[fileNo]}:${tLine[t]}`);
      for (const bf of nm.owners) {
        const list = pairNames.get(bf);
        if (list) list.push(id);
        else pairNames.set(bf, [id]);
      }
    }
  }
}

function compareCode(text, fam) {
  const n = tokenize(text, fam);
  const m = Math.max(0, n - K + 1);
  if (kgN.length < m) {
    const size = Math.max(m, kgN.length * 2);
    kgN = new Float64Array(size);
    kgV = new Float64Array(size);
    kgI = new Uint8Array(size);
  }
  roll(tNorm, n, kgN);
  roll(tRaw, n, kgV);
  informative(n, kgI);
  runs(NG, kgN, m, nBest, touchedN, true);
  runs(VG, kgV, m, vBest, touchedV, false);
  eachLine(n, (_line, exact, norm) => {
    const x = XL.map.get(exact);
    if (x !== undefined && seen(XL, x) && XL.occ[x].length <= OCC_CAP) {
      let last = -1;
      for (const code of XL.occ[x]) {
        const bf = code >>> 20;
        if (bf === last) continue;
        last = bf;
        const list = pairLines.get(bf);
        if (list) list.push(x);
        else pairLines.set(bf, [x]);
      }
    }
    const nl = NL.map.get(norm);
    if (nl !== undefined) seen(NL, nl);
  });
  compareNames(text, n, fam);
  settleRuns(nBest, touchedN);
  settleRuns(vBest, touchedV);
  for (const [bf, ids] of pairFp) if (ids.length >= 2) pairsByOwn[bf].push({ file: fileNo, ids });
  pairFp.clear();
  for (const [bf, ids] of pairLines) if (ids.length >= 3) linePairsByOwn[bf].push({ file: fileNo, ids });
  pairLines.clear();
  for (const [bf, ids] of pairNames) if (ids.length >= 3) namePairsByOwn[bf].push({ file: fileNo, ids });
  pairNames.clear();
  return n;
}

function compareWording(text, rel) {
  const t = fold(text.replace(MARKER, ''));
  let h = 0;
  for (let i = 0; i < t.length; i++) {
    if (i >= WL) h = (h - ((t.charCodeAt(i - WL) * WPOW) % WP) + WP) % WP;
    h = (h * WB + t.charCodeAt(i)) % WP;
    if (i < WL - 1 || !wordBloom[h & 0xffffff]) continue;
    const list = wordKeys.get(h);
    if (!list) continue;
    for (const u of list) {
      const unit = units[u];
      if (unit.lastFile === fileNo || !t.startsWith(unit.text, i - WL + 1)) continue;
      unit.lastFile = fileNo;
      unit.files++;
      unit.repos.add(repoNo);
      if (LICENCE_FILE.test(rel)) unit.licence = true;
      if (unit.examples.length < 3) unit.examples.push(rel);
    }
  }
}

const repoNames = readdirSync(refRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('.') && (!onlyRefs || onlyRefs.has(e.name)))
  .map((e) => e.name)
  .sort((a, b) => a.localeCompare(b));
if (repoNames.length === 0) throw new Error(`no reference projects found in ${refRoot}`);
if (repoNames.length > 255) throw new Error('more than 255 reference projects: widen the per-hash counters');

const refFiles = []; // file number -> 'repo/path'
const repos = [];
const identical = new Map(); // Bungee file -> reference files with the same bytes
console.log(`Bungee: ${own.length} code files, ${ownTokens} tokens, ${names.length} names, ${units.length} comment and wording pieces, ${hashedOwn} files hashed. Comparing with ${repoNames.length} reference projects.`);
for (const name of repoNames) {
  repoNo = repos.length;
  const t0 = Date.now();
  const dir = join(refRoot, name);
  const repo = { name, commit: headCommit(dir), files: 0, hashed: 0, codeFiles: 0, tokens: 0, textFiles: 0, skipped: { folder: 0, lock: 0, env: 0, binary: 0, large: 0, minified: 0 } };
  repos.push(repo);
  for (const path of walk(dir, [], HASH_SKIP)) {
    const rel = path.slice(refRoot.length + 1);
    const base = baseName(rel);
    if (ENV_FILE.test(base)) {
      repo.skipped.env++;
      continue;
    }
    if (LOCKFILES.has(base)) {
      repo.skipped.lock++;
      continue;
    }
    let size;
    try {
      size = statSync(path).size;
    } catch {
      continue;
    }
    repo.files++;
    let bytes = null;
    const sameSize = ownBySize.get(size);
    if (sameSize) {
      bytes = readFileSync(path);
      repo.hashed++;
      const h = sha(bytes);
      for (const o of sameSize) if (o.hash === h) (identical.get(o.rel) ?? identical.set(o.rel, []).get(o.rel)).push(rel);
    }
    const e = ext(base);
    if (rel.split('/').slice(1, -1).some((d) => SKIP_DIRS.has(d))) {
      repo.skipped.folder++;
      continue;
    }
    if (BINARY_EXT.has(e) || base === '.DS_Store') {
      repo.skipped.binary++;
      continue;
    }
    if (size > MAX_BYTES) {
      repo.skipped.large++;
      continue;
    }
    bytes ??= readFileSync(path);
    if (bytes.subarray(0, 8000).includes(0)) {
      repo.skipped.binary++;
      continue;
    }
    const text = bytes.toString('utf8');
    const fam = FAMILY[e];
    if (fam) {
      let longest = 0;
      for (let a = 0, q = text.indexOf('\n'); a < text.length; a = q + 1, q = text.indexOf('\n', a)) {
        const stop = q < 0 ? text.length : q;
        if (stop - a > longest) longest = stop - a;
        if (q < 0) break;
      }
      if (longest > MAX_LINE || /\.min\.(js|css)$/.test(base)) {
        repo.skipped.minified++;
        continue;
      }
    }
    fileNo = refFiles.length;
    refFiles.push(rel);
    if (fam) {
      repo.codeFiles++;
      repo.tokens += compareCode(text, fam);
    }
    repo.textFiles++;
    compareWording(text, rel);
  }
  console.log(`  [${repoNo + 1}/${repoNames.length}] ${name}: ${repo.codeFiles} code files, ${(repo.tokens / 1e6).toFixed(1)}M tokens, ${repo.textFiles} text files, ${repo.hashed} hashed (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

// ---------------------------------------------------------------------------
// Results

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const isDistinct = (ix, id) => ix.repos[id] > 0 && ix.repos[id] < COMMON;
const ownName = (nm) => !nm.library && !nm.apple;
const uncommonName = (nm) => ownName(nm) && nm.repos > 0 && nm.repos < COMMON;

/** Every maximal shared normalised run of at least `min` tokens between a Bungee file and one reference file. */
function sharedRuns(f, refRel, min) {
  const text = readFileSync(join(refRoot, refRel), 'utf8');
  const n = tokenize(text, FAMILY[ext(refRel)]);
  const m = Math.max(0, n - K + 1);
  const rk = new Float64Array(m), ri = new Uint8Array(m);
  roll(tNorm, n, rk);
  informative(n, ri);
  const at = new Map();
  for (let p = 0; p < m; p++) if (ri[p]) (at.get(rk[p]) ?? at.set(rk[p], []).get(rk[p])).push(p);
  const found = [];
  for (let p = 0; p < f.m; p++) {
    if (!f.info[p]) continue;
    const list = at.get(f.kgN[p]);
    if (!list || list.length > OCC_CAP) continue;
    for (const r of list) {
      if (p > 0 && r > 0 && f.info[p - 1] && ri[r - 1] && f.kgN[p - 1] === rk[r - 1]) continue; // not the start of a run
      let j = 0;
      while (p + j < f.m && r + j < m && f.info[p + j] && ri[r + j] && f.kgN[p + j] === rk[r + j]) j++;
      const len = j + K - 1;
      if (len < min) continue;
      let total = 0, same = 0;
      for (let q = 0; q < len; q++)
        if (f.kind[p + q] >= NAME) {
          total++;
          if (f.raw[p + q] === tRaw[r + q]) same++;
        }
      found.push({ tokens: len, own: [f.line[p], f.line[p + len - 1]], ref: [tLine[r], tLine[r + len - 1]], agree: total ? same / total : 1 });
    }
  }
  return found.sort((a, b) => b.tokens - a.tokens);
}

/** The uncommon non-trivial lines a Bungee file shares exactly with one reference file: [Bungee line, reference line]. */
function sharedLines(f, refRel) {
  const n = tokenize(readFileSync(join(refRoot, refRel), 'utf8'), FAMILY[ext(refRel)]);
  const at = new Map();
  eachLine(n, (line, exact) => {
    const x = XL.map.get(exact);
    if (x !== undefined && !at.has(x)) at.set(x, line);
  });
  return f.lines.filter((l) => isDistinct(XL, l.x) && at.has(l.x)).map((l) => [l.line, at.get(l.x)]);
}

/** "3, 7-9" for a sorted list of line numbers. */
function ranges(list) {
  const out = [];
  for (const v of list) {
    const r = out[out.length - 1];
    if (r && v <= r[1] + 1) r[1] = Math.max(r[1], v);
    else out.push([v, v]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ');
}

const results = own.map((f) => {
  let found = 0, distinct = 0;
  for (const id of f.fps) {
    if (NG.repos[id] > 0) found++;
    if (isDistinct(NG, id)) distinct++;
  }
  let best = null;
  for (const pair of pairsByOwn[f.bf]) {
    const d = pair.ids.reduce((s, id) => s + (isDistinct(NG, id) ? 1 : 0), 0);
    if (!best || d > best.distinct || (d === best.distinct && pair.ids.length > best.shared)) best = { file: pair.file, shared: pair.ids.length, distinct: d };
  }
  const lines = { nonTrivial: f.lines.length, exact: 0, exactDistinct: 0, normalised: 0, normalisedDistinct: 0, oneFile: null };
  for (const l of f.lines) {
    if (XL.repos[l.x] > 0) lines.exact++;
    if (isDistinct(XL, l.x)) lines.exactDistinct++;
    if (NL.repos[l.nl] > 0) lines.normalised++;
    if (isDistinct(NL, l.nl)) lines.normalisedDistinct++;
  }
  for (const pair of linePairsByOwn[f.bf]) {
    const d = pair.ids.reduce((s, id) => s + (isDistinct(XL, id) ? 1 : 0), 0);
    if (d > 0 && (!lines.oneFile || d > lines.oneFile.distinct)) lines.oneFile = { ref: refFiles[pair.file], shared: pair.ids.length, distinct: d };
  }
  const nameList = [...f.names].map((id) => names[id]);
  const fileNames = { distinctive: nameList.length, shared: nameList.filter((nm) => nm.repos > 0).length, uncommon: nameList.filter(uncommonName).length, oneFile: null };
  for (const pair of namePairsByOwn[f.bf]) {
    const d = pair.ids.filter((id) => uncommonName(names[id]));
    if (d.length && (!fileNames.oneFile || d.length > fileNames.oneFile.distinct)) fileNames.oneFile = { ref: refFiles[pair.file], shared: pair.ids.length, distinct: d.length, names: d.map((id) => names[id].text) };
  }
  const run = (b) => (b.file < 0 ? null : { tokens: b.tokens, ref: refFiles[b.file], refLines: b.ref, ownLines: b.own, agree: b.agree });
  const oneShare = best && f.fps.length ? best.distinct / f.fps.length : 0;
  const r = {
    file: f.rel,
    tokens: f.n,
    fingerprints: f.fps.length,
    shared: found,
    sharedShare: f.fps.length ? found / f.fps.length : 0,
    distinct,
    distinctShare: f.fps.length ? distinct / f.fps.length : 0,
    best: best && { ref: refFiles[best.file], shared: best.shared, distinct: best.distinct, share: oneShare },
    structureRun: run(nBest[f.bf]),
    verbatimRun: run(vBest[f.bf]),
    lines,
    names: fileNames,
    flags: [],
  };
  const vRun = r.verbatimRun?.tokens ?? 0, sRun = r.structureRun?.tokens ?? 0, oneLines = lines.oneFile?.distinct ?? 0, oneNames = fileNames.oneFile?.distinct ?? 0;
  const flag = (rule, ref, why) => r.flags.push({ rule, ref, why });
  if (vRun >= FLAG.verbatimRun) flag('verbatimRun', r.verbatimRun.ref, `verbatim run of ${vRun} tokens`);
  if (sRun >= FLAG.structureRun) flag('structureRun', r.structureRun.ref, `structural run of ${sRun} tokens`);
  if (oneShare >= FLAG.oneFileShare && best.distinct >= FLAG.oneFileMin) flag('oneFileShare', r.best.ref, `${pct(oneShare)} of fingerprints (${best.distinct}) shared with one file`);
  if (oneLines >= FLAG.oneFileLines) flag('oneFileLines', lines.oneFile.ref, `${oneLines} uncommon lines shared exactly with one file`);
  if (oneNames >= FLAG.oneFileNames) flag('oneFileNames', fileNames.oneFile.ref, `${oneNames} uncommon names shared with one file`);
  // How close the file comes to a threshold: 1 or more means it passes one.
  const shareScore = Math.min(oneShare / FLAG.oneFileShare, (best?.distinct ?? 0) / FLAG.oneFileMin);
  r.score = Math.max(vRun / FLAG.verbatimRun, sRun / FLAG.structureRun, shareScore, oneLines / FLAG.oneFileLines, oneNames / FLAG.oneFileNames);
  return r;
});
for (const r of results) {
  if (!r.flags.length) continue;
  const f = own.find((o) => o.rel === r.file);
  if (r.best) r.runsWithBest = sharedRuns(f, r.best.ref, 40).slice(0, 8);
  if (r.lines.oneFile) r.lines.oneFile.pairs = sharedLines(f, r.lines.oneFile.ref);
}

const wording = units
  .filter((u) => u.files > 0)
  .map((u) => ({ text: u.text, sources: [...u.sources].sort(), where: u.where, repos: u.repos.size, files: u.files, examples: u.examples, licence: u.licence, flagged: !u.licence && u.text.length >= FLAG_WORDING && u.repos.size < COMMON }))
  .sort((a, b) => Number(b.flagged) - Number(a.flagged) || Number(a.licence) - Number(b.licence) || b.text.length - a.text.length);

const ranked = [...results].sort((a, b) => b.score - a.score);
const flagged = ranked.filter((r) => r.flags.length);
const flaggedWording = wording.filter((w) => w.flagged);
const refTokens = repos.reduce((s, r) => s + r.tokens, 0);
const refCode = repos.reduce((s, r) => s + r.codeFiles, 0);
const refText = repos.reduce((s, r) => s + r.textFiles, 0);
const refAll = repos.reduce((s, r) => s + r.files, 0);
const refHashed = repos.reduce((s, r) => s + r.hashed, 0);
const seconds = (Date.now() - started) / 1000;
const totals = {
  fingerprints: results.reduce((s, r) => s + r.fingerprints, 0),
  shared: results.reduce((s, r) => s + r.shared, 0),
  distinct: results.reduce((s, r) => s + r.distinct, 0),
  nonTrivialLines: results.reduce((s, r) => s + r.lines.nonTrivial, 0),
  exactLines: results.reduce((s, r) => s + r.lines.exact, 0),
  exactDistinctLines: results.reduce((s, r) => s + r.lines.exactDistinct, 0),
};
const sharedNames = names.filter((nm) => nm.repos > 0);
const nameClasses = {
  library: sharedNames.filter((nm) => nm.library),
  apple: sharedNames.filter((nm) => !nm.library && nm.apple),
  common: sharedNames.filter((nm) => ownName(nm) && nm.repos >= COMMON),
  uncommon: sharedNames.filter(uncommonName),
};
const byRarity = (a, b) => a.repos - b.repos || wordsOf(b.text).length - wordsOf(a.text).length || b.text.length - a.text.length || a.text.localeCompare(b.text);
nameClasses.uncommon.sort(byRarity);
const textBy = (source) => {
  const all = units.filter((u) => u.sources.has(source));
  const hit = all.filter((u) => u.files > 0);
  return { all: all.length, found: hit.length, licence: hit.filter((u) => u.licence).length, common: hit.filter((u) => !u.licence && u.repos.size >= COMMON).length };
};
const textCounts = { comment: textBy('comment'), string: textBy('string'), html: textBy('html'), data: textBy('data') };

/** The highest figure among files that pass no threshold: how far ordinary code gets. */
function highest(get) {
  let top = { value: 0, file: '-' };
  for (const r of results) if (!r.flags.length && get(r) > top.value) top = { value: get(r), file: r.file };
  return top;
}
const calm = {
  verbatimRun: highest((r) => r.verbatimRun?.tokens ?? 0),
  structureRun: highest((r) => r.structureRun?.tokens ?? 0),
  oneFileShare: highest((r) => ((r.best?.distinct ?? 0) >= FLAG.oneFileMin ? r.best.share : 0)),
  oneFileLines: highest((r) => r.lines.oneFile?.distinct ?? 0),
  oneFileNames: highest((r) => r.names.oneFile?.distinct ?? 0),
};
const stale = known.filter((k) => !k.lines);
for (const k of stale) console.log(`Warning: the reviewed passage in ${k.file} (${k.why}) was not found; update KNOWN.`);

// Every match that passes a threshold, with its class from REVIEWED.
const findings = [];
for (const r of flagged)
  for (const fl of r.flags) findings.push({ kind: fl.rule === 'oneFileNames' ? 'names' : 'code', file: r.file, ref: fl.ref, what: fl.why });
for (const w of flaggedWording)
  findings.push({ kind: 'text', file: w.where[0].replace(/:\d+$/, ''), at: w.where[0], ref: w.examples[0], text: w.text, what: `${w.text.length} characters of ${w.sources.join(' and ')} text, found in ${count(w.repos, 'project', 'projects')}` });
for (const [rel, refs] of identical) findings.push({ kind: 'file', file: rel, ref: refs[0], refs, what: `identical bytes, in ${count(refs.length, 'reference file', 'reference files')}` });
const reviewed = REVIEWED.map((x) => ({ ...x, used: 0 }));
for (const fd of findings) {
  const hit = reviewed.find((x) => x.kind === fd.kind && (x.file === undefined || x.file === fd.file) && (x.ref === undefined || x.ref === fd.ref) && (x.text === undefined || x.text === fd.text));
  if (hit) hit.used++;
  fd.verdict = hit ? hit.verdict : 'concern';
  fd.why = hit ? hit.why : 'Not reviewed yet.';
}
const concerns = findings.filter((fd) => fd.verdict !== 'expected');
const unusedReviews = onlyRefs ? [] : reviewed.filter((x) => !x.used);
for (const x of unusedReviews) console.log(`Warning: a REVIEWED entry matched nothing: ${x.kind} ${x.file ?? ''} ${x.ref ?? ''} ${x.text ?? ''}`);

mkdirSync(dirname(jsonPath), { recursive: true });
writeFileSync(
  jsonPath,
  JSON.stringify(
    {
      date: new Date().toISOString(), seconds, commit: ownCommit, dirty: ownDirty,
      settings: { K, W, MIN_KINDS, COMMON, MIN_LINE_TOKENS, OCC_CAP, WORDING_MIN, MAX_BYTES, MAX_LINE, NAME_MIN, FLAG, FLAG_WORDING },
      own: { codeFiles: own.length, dataFiles: dataFiles.length, hashedFiles: hashedOwn, tokens: ownTokens, lines: ownLines, comments: ownComments, names: names.length, wordingPieces: units.length, libraryTypeFiles: libraryFiles },
      known: known.map((k) => ({ file: k.file, lines: k.lines, why: k.why })),
      references: repos, totals, highestUnflagged: calm,
      verdict: concerns.length ? 'fail' : 'pass', findings,
      files: ranked.map(({ flags, ...r }) => ({ ...r, flags: flags.map((x) => x.why) })),
      names: {
        counts: { distinctive: names.length, shared: sharedNames.length, library: nameClasses.library.length, apple: nameClasses.apple.length, common: nameClasses.common.length, uncommon: nameClasses.uncommon.length },
        uncommon: nameClasses.uncommon.map((nm) => ({ name: nm.text, where: nm.where, repos: nm.repos, files: nm.files, examples: nm.examples })),
      },
      text: textCounts, wording,
      identical: [...identical].map(([own, refs]) => ({ own, refs })),
    },
    null,
    1,
  ) + '\n',
);

console.log(`\nTop files by overlap:`);
for (const r of ranked.slice(0, 10))
  console.log(`  ${r.file}: verbatim run ${r.verbatimRun?.tokens ?? 0}, structural run ${r.structureRun?.tokens ?? 0}, ${pct(r.best?.share ?? 0)} of fingerprints with one file, ${r.lines.oneFile?.distinct ?? 0} uncommon lines and ${r.names.oneFile?.distinct ?? 0} uncommon names with one file${r.flags.length ? '  FLAGGED' : ''}`);
console.log(`Names: ${sharedNames.length} of ${names.length} found in the references, ${nameClasses.uncommon.length} of them uncommon and not API.`);
console.log(`Comments and wording: ${wording.length} of ${units.length} pieces found in the references, ${flaggedWording.length} flagged.`);
console.log(`Files: ${identical.size} of ${hashedOwn} Bungee files identical to a reference file.`);
for (const fd of findings) console.log(`  ${fd.verdict === 'expected' ? 'expected' : 'CONCERN '} ${fd.kind}: ${fd.at ?? fd.file} ~ ${fd.ref}: ${fd.what}`);

// ---------------------------------------------------------------------------
// The report

if (!onlyRefs) {
  const REVIEW_START = '<!-- human-review:start -->', REVIEW_END = '<!-- human-review:end -->';
  const old = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
  const review = old.includes(REVIEW_START) && old.includes(REVIEW_END) ? old.slice(old.indexOf(REVIEW_START), old.indexOf(REVIEW_END) + REVIEW_END.length) : `${REVIEW_START}\nNot reviewed yet.\n${REVIEW_END}`;
  const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  const code = (s) => `\`${cell(s)}\``;
  const runCell = (x) => (x ? `${x.tokens} (${Math.round(100 * x.agree)}% same names)` : '0');
  const short = (t, n) => (t.length > n ? t.slice(0, n - 3) + '...' : t);
  const lines = [];
  const say = (...l) => lines.push(...l);
  const licenceText = wording.filter((w) => w.licence);
  const kindName = { code: 'Code', names: 'Names', text: 'Text', file: 'File' };
  say(
    '# Clean-room similarity report',
    '',
    'Generated by `scripts/clean-room-check.mjs` (`npm run clean-room`). Everything above "Human review" is rewritten on each run.',
    '',
    `- Date: ${today}`,
    `- Bungee commit compared: \`${ownCommit}\`${ownDirty ? ' (the working tree, which had uncommitted changes)' : ''}`,
    `- Run time: ${Math.floor(seconds)} s`,
    `- Bungee side: ${own.length} code files (${ownLines} lines, ${ownTokens} tokens), ${dataFiles.length} test data files, and ${hashedOwn} files compared by hash`,
    `- Reference side: ${repos.length} projects, ${refAll} files outside \`.git\` and \`node_modules\`; ${refCode} code files (${refTokens} tokens); ${refText} text files searched for comments and wording; ${refHashed} files hashed`,
    '',
    '## Verdict',
    '',
    concerns.length
      ? `**Fail.** ${count(findings.length, 'match passes', 'matches pass')} a threshold and ${count(concerns.length, 'is a concern', 'are concerns')}: ${concerns.map((fd) => `${fd.kind} \`${fd.at ?? fd.file}\` ~ \`${fd.ref}\``).join('; ')}. See the table below.`
      : findings.length
        ? `**Pass.** ${count(findings.length, 'match passes', 'matches pass')} a threshold. Each was looked at by eye and is expected, for the reason given in the table below. No match is a concern.`
        : '**Pass.** No match passes a threshold.',
    '',
    '## Results',
    '',
    `- **Code runs.** ${totals.shared} of Bungee's ${totals.fingerprints} fingerprints (${pct(totals.fingerprints ? totals.shared / totals.fingerprints : 0)}) occur in some reference file, ${totals.distinct} (${pct(totals.fingerprints ? totals.distinct / totals.fingerprints : 0)}) once idioms found in ${COMMON} or more projects are left out. ${count(flagged.filter((r) => r.flags.some((x) => x.rule !== 'oneFileNames' && x.rule !== 'oneFileLines')).length, 'file passes', 'files pass')} a run or share threshold.`,
    `- **Lines.** ${totals.exactLines} of ${totals.nonTrivialLines} non-trivial lines occur exactly in a reference file, ${totals.exactDistinctLines} of them in fewer than ${COMMON} projects. ${count(flagged.filter((r) => r.flags.some((x) => x.rule === 'oneFileLines')).length, 'file passes', 'files pass')} the line threshold.`,
    `- **Names.** Bungee has ${names.length} distinctive names; ${sharedNames.length} occur in reference code. Of those, ${nameClasses.library.length} are declared by Bungee's dependencies, ${nameClasses.apple.length} are Apple framework names and ${nameClasses.common.length} occur in ${COMMON} or more projects. ${nameClasses.uncommon.length} are left. ${count(flagged.filter((r) => r.flags.some((x) => x.rule === 'oneFileNames')).length, 'file passes', 'files pass')} the name threshold.`,
    `- **Comments.** ${textCounts.comment.found} of ${textCounts.comment.all} comment pieces occur in a reference text file; ${textCounts.comment.licence} of them are licence text and ${textCounts.comment.common} occur in ${COMMON} or more projects.`,
    `- **Wording.** ${textCounts.string.found} of ${textCounts.string.all} string pieces, ${textCounts.html.found} of ${textCounts.html.all} HTML text pieces and ${textCounts.data.found} of ${textCounts.data.all} test data pieces occur in a reference text file. ${licenceText.length} of all the comment and wording matches are licence text. ${count(flaggedWording.length, 'match passes', 'matches pass')} the wording threshold.`,
    `- **Files.** ${identical.size} of ${hashedOwn} Bungee files ${identical.size === 1 ? 'is' : 'are'} byte for byte the same as a reference file (${refHashed} reference files had the same size as a Bungee file and were hashed).`,
    '',
    '## Matches that pass a threshold',
    '',
  );
  if (!findings.length) say('None.', '');
  else {
    say('| # | Kind | Bungee | Reference | Why it is listed | Class | Reason |', '| ---: | --- | --- | --- | --- | --- | --- |');
    findings.forEach((fd, i) => say(`| ${i + 1} | ${kindName[fd.kind]} | ${code(fd.at ?? fd.file)} | ${code(fd.ref)} | ${cell(fd.kind === 'text' ? `"${fd.text}": ${fd.what}` : fd.what)} | ${fd.verdict === 'expected' ? 'Expected' : '**Concern**'} | ${cell(fd.why)} |`));
    say('');
  }
  for (const r of flagged) {
    say(`### \`${r.file}\``, '', `- Why: ${r.flags.map((x) => `${x.why} (\`${x.ref}\`)`).join('; ')}`, `- Best reference file by fingerprints: \`${r.best?.ref ?? '-'}\`, ${r.best?.distinct ?? 0} uncommon fingerprints (${pct(r.best?.share ?? 0)})`);
    for (const x of r.runsWithBest ?? []) say(`  - ${x.tokens} tokens: Bungee lines ${x.own.join('-')}, reference lines ${x.ref.join('-')}, ${Math.round(100 * x.agree)}% of names and literals the same`);
    for (const [label, x] of [['structural', r.structureRun], ['verbatim', r.verbatimRun]])
      if (x) say(`- Longest ${label} run: ${x.tokens} tokens, Bungee lines ${x.ownLines.join('-')} ~ \`${x.ref}\` lines ${x.refLines.join('-')}, ${Math.round(100 * x.agree)}% of names and literals the same`);
    const one = r.lines.oneFile;
    if (one?.pairs?.length) say(`- Uncommon lines shared exactly with \`${one.ref}\`: Bungee lines ${ranges(one.pairs.map((p) => p[0]))} ~ reference lines ${ranges([...one.pairs.map((p) => p[1])].sort((a, b) => a - b))}`);
    const nm = r.names.oneFile;
    if (nm && nm.distinct >= FLAG.oneFileNames) say(`- Uncommon names shared with \`${nm.ref}\`: ${nm.names.map((x) => `\`${x}\``).join(', ')}`);
    say('');
  }
  for (const [rel, refs] of identical) say(`- \`${rel}\` has the same bytes as ${refs.slice(0, 5).map((x) => `\`${x}\``).join(', ')}${refs.length > 5 ? ` and ${refs.length - 5} more` : ''}.`);
  if (identical.size) say('');
  if (unusedReviews.length) {
    say('### Review entries that matched nothing', '', 'These entries in `REVIEWED` no longer match anything. They can be removed.', '');
    for (const x of unusedReviews) say(`- ${x.kind} ${x.file ? `\`${x.file}\`` : ''} ${x.ref ? `~ \`${x.ref}\`` : ''} ${x.text ? `"${x.text}"` : ''}`);
    say('');
  }
  say(
    '## Matches classed as expected without review',
    '',
    'These are counted and kept in `test-results/clean-room.json`. They are left out of the thresholds for the reason given.',
    '',
    `- **Common idiom.** A fingerprint, line, name, comment or string found in ${COMMON} or more of the ${repos.length} projects is an idiom of the language, a framework or an API, not any one project's code. Code: ${totals.shared - totals.distinct} fingerprints and ${totals.exactLines - totals.exactDistinctLines} lines. Names: ${nameClasses.common.length}, for example ${nameClasses.common.slice(0, 6).map((nm) => `\`${nm.text}\``).join(', ') || '-'}. Comments and wording: ${wording.filter((w) => !w.licence && w.repos >= COMMON).length}.`,
    `- **Licence text.** ${licenceText.length} pieces of Bungee text are found in licence files (LICENSE, COPYING, NOTICE, third-party notices), all from ${[...new Set(licenceText.map((w) => w.where[0].replace(/:\d+$/, '')))].map((x) => `\`${x}\``).join(', ') || '-'}. The MIT licence text is the same everywhere by design.`,
    `- **Library names.** ${nameClasses.library.length} shared names are declared in the type files of Bungee's own dependencies (${libraryFiles} \`.d.ts\` files under \`node_modules\`: Node, the DOM, Electron, Vitest, Playwright, the MCP SDK and others). For example ${nameClasses.library.slice(0, 8).map((nm) => `\`${nm.text}\``).join(', ') || '-'}.`,
    `- **Apple framework names.** ${nameClasses.apple.length} shared names have an Apple framework prefix (AX, CG, CF, NS, AV, SC, UT, kVK_ and others). For example ${nameClasses.apple.slice(0, 8).map((nm) => `\`${nm.text}\``).join(', ') || '-'}.`,
    `- **Short or one-word names** (\`click\`, \`result\`, \`config\`) are not counted as distinctive at all.`,
    `- **Trivial lines** (fewer than ${MIN_LINE_TOKENS} tokens, punctuation and keywords only, imports, includes, short \`require\` lines) are not counted.`,
    '',
  );
  say('Reviewed passages left out of the comparison:', '');
  if (!known.length) say('None.', '');
  else {
    say('| Bungee file | Lines | Why |', '| --- | --- | --- |');
    for (const k of known) say(`| \`${k.file}\` | ${k.lines ? k.lines.join('-') : '**not found: update `KNOWN`**'} | ${cell(k.why)} |`);
    say('');
  }
  say(
    '## Method',
    '',
    'Bungee side, code: the project\'s own source as git sees it (tracked and new files, ignored ones left out) under `packages/*/src`, `packages/*/test`, `apps/desktop/src`, `apps/desktop/test`, `apps/desktop/native`, `scripts/` and `npm/`, with the extensions .ts .mjs .cjs .js .swift .html .css .py. The instructions to the model are string literals in this code (`packages/core/src/engine/prompt.ts` and others), and the interface wording is in the renderer HTML and code, so both are covered. Test data: `.json`, `.sse` and `.ndjson` files under the test folders, searched for wording only. Hash: every file git sees in the project, icons and screenshots included, apart from lockfiles, licence files and empty files. Bungee\'s own documentation (`README.md`, `docs/`) is compared by hash only.',
    '',
    `Reference side: every file in each project under \`references/\` with a code extension (${Object.keys(FAMILY).join(', ')}). Skipped: the folders ${[...SKIP_DIRS].map((d) => `\`${d}\``).join(', ')}; lockfiles; \`.env\` files (never opened); symbolic links; binary files by extension or by a NUL byte; files over ${MAX_BYTES / 1024} KB; code files with a line over ${MAX_LINE} characters or named \`.min.js\`/\`.min.css\` (minified). The comment and wording search reads every remaining text file, Markdown, JSON and YAML included. The hash comparison also looks inside the skipped folders, apart from \`.git\` and \`node_modules\`. The references are only read: no script, build or binary of theirs is run, and their commits are read from their \`.git\` folders.`,
    '',
    '1. **Tokens.** Each file is split into names, keywords, numbers, strings and punctuation. Comments are dropped and spacing is ignored. In the *normalised* form every name becomes one placeholder, every number another and every string a third, while language keywords stay as they are, so code with renamed variables still matches. In CSS and HTML, property, tag and attribute names are the language\'s vocabulary and are kept. The *verbatim* form keeps every token as written.',
    `2. **Shared token runs.** Every run of ${K} consecutive tokens (a k-gram) is hashed, in both forms. K-grams with fewer than ${MIN_KINDS} different normalised tokens are filler, such as a list or a table of strings, and are not compared. Bungee's fingerprints are picked by winnowing with a window of ${W}, as MOSS does: every shared passage of ${K + W - 1} tokens or more leaves at least one. For each Bungee file the check reports the share of its fingerprints found in any reference file, the reference file sharing the most, and the longest run of tokens shared with one reference file, in order, both normalised (structural) and verbatim. For the structural run it also gives how many of its names and literals are the same in both files: a copy keeps most of them, a coincidence of structure keeps few.`,
    `3. **Shared lines.** Each source line is reduced to its tokens. Trivial lines (see above) are not counted. The rest are compared exactly (spacing and comments ignored) and normalised.`,
    `4. **Names.** A name in Bungee's code, or a string shaped like one (an event name, a key, a tool name), is distinctive when it has two or more words (camelCase, snake_case or kebab-case) and ${NAME_MIN} characters or more. Each is looked up in the names and strings of every reference code file. Names declared by Bungee's dependencies and Apple framework names are API and are counted apart.`,
    `5. **Common idiom.** A fingerprint, line, name or text found in ${COMMON} or more of the ${repos.length} reference projects is an idiom, not any one project's code. Shares and counts are given with these left out ("uncommon"); raw figures are in \`test-results/clean-room.json\`.`,
    `6. **Comments and wording.** Every comment line in Bungee, and every sentence of a comment that runs over several lines, is a piece of text. So is every line of a string literal or template (and every sentence of a line over 80 characters), every line of HTML text and every string in the test data. Each piece of at least ${WORDING_MIN} characters with at least four words is looked for in every reference text file after folding case, quotes and spacing, with comment markers at the start of lines removed on both sides. Matches in licence files are standard legal text and are listed but not flagged. A piece with one word changed is not matched.`,
    `7. **Files.** Each Bungee file's SHA-256 is compared with that of every reference file of the same size. Images are compared as bytes, so an icon that was redrawn or re-encoded is not matched.`,
    `8. **Review.** Every match that passes a threshold is looked at by eye. If it is expected, it goes into \`REVIEWED\` in the script with the reason, and the report shows it as expected. Any other match is a concern, and the run exits with status 1. A few passages that are a published algorithm or the language's own data are listed in \`KNOWN\` and left out of the comparison; nothing else is.`,
    '',
    '## Thresholds',
    '',
    'A match passes a threshold when any of these holds:',
    '',
    `- a verbatim run of **${FLAG.verbatimRun} tokens** or more: about five lines identical, names and literals included;`,
    `- a structural run of **${FLAG.structureRun} tokens** or more: about ten to fifteen lines with the same shape token for token, the size of a whole function;`,
    `- **${pct(FLAG.oneFileShare)}** or more of the file's fingerprints found in one reference file, counting only those fewer than ${COMMON} projects share, when that is at least **${FLAG.oneFileMin}** fingerprints: a file adapted from another with its runs broken up by edits;`,
    `- **${FLAG.oneFileLines}** or more non-trivial lines found exactly in one reference file, each in fewer than ${COMMON} projects;`,
    `- **${FLAG.oneFileNames}** or more distinctive names found in one reference file, each in fewer than ${COMMON} projects and none of them library or Apple names;`,
    `- a comment or wording match of at least **${FLAG_WORDING} characters** (a full sentence) that fewer than ${COMMON} projects contain;`,
    '- any Bungee file with the same bytes as a reference file.',
    '',
    `Why these: copying shows up against one reference file, so the share, line and name rules count what one file shares; idioms are spread over many files and projects. Shared idioms (a timer that stops on abort, the path preamble of a Node script, a window list from the macOS API, a run of test assertions, a WAV header) give runs well short of the thresholds. In this run the highest figures among files that pass no threshold are: a verbatim run of ${calm.verbatimRun.value} tokens (\`${calm.verbatimRun.file}\`), a structural run of ${calm.structureRun.value} (\`${calm.structureRun.file}\`), ${pct(calm.oneFileShare.value)} of fingerprints with one file (\`${calm.oneFileShare.file}\`), ${calm.oneFileLines.value} uncommon lines with one file (\`${calm.oneFileLines.file}\`) and ${calm.oneFileNames.value} uncommon names with one file (\`${calm.oneFileNames.file}\`).`,
    '',
    '## Reference projects',
    '',
    '| Project | Commit | Files | Code files | Tokens | Text files | Hashed | Skipped (folder / lock / env / binary / large / minified) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...repos.map((r) => `| ${r.name} | \`${r.commit}\` | ${r.files} | ${r.codeFiles} | ${r.tokens} | ${r.textFiles} | ${r.hashed} | ${Object.values(r.skipped).join(' / ')} |`),
    '',
    '## The 20 Bungee files with the most overlap',
    '',
    'Ranked by how close the file comes to any threshold. "Fingerprints" gives the share found anywhere, then the share once common idioms are left out. "Best reference file" is the one sharing the most uncommon fingerprints, with their count and share of the file. Runs are in tokens; line ranges are Bungee lines ~ reference lines. The last column gives the most uncommon lines and names this file shares with one reference file.',
    '',
    '| Bungee file | Tokens | Fingerprints: any (uncommon) | Best reference file: uncommon fingerprints | Longest structural run | Longest verbatim run | Lines: exact (uncommon) / non-trivial | With one file: lines, names |',
    '| --- | ---: | --- | --- | --- | --- | --- | --- |',
    ...ranked
      .slice(0, 20)
      .map((r) => {
        const sr = r.structureRun ? `${runCell(r.structureRun)}<br>${r.structureRun.ownLines.join('-')} ~ ${code(r.structureRun.ref)}:${r.structureRun.refLines.join('-')}` : '0';
        const vr = r.verbatimRun ? `${r.verbatimRun.tokens}<br>${r.verbatimRun.ownLines.join('-')} ~ ${code(r.verbatimRun.ref)}:${r.verbatimRun.refLines.join('-')}` : '0';
        const best = r.best ? `${code(r.best.ref)}: ${r.best.distinct} (${pct(r.best.share)})` : '-';
        return `| ${code(r.file)} | ${r.tokens} | ${pct(r.sharedShare)} (${pct(r.distinctShare)}) | ${best} | ${sr} | ${vr} | ${r.lines.exact} (${r.lines.exactDistinct}) / ${r.lines.nonTrivial} | ${r.lines.oneFile?.distinct ?? 0}, ${r.names.oneFile?.distinct ?? 0}${r.names.oneFile ? ` (${code(r.names.oneFile.ref)})` : ''} |`;
      }),
    '',
  );
  const topNames = nameClasses.uncommon.slice(0, 40);
  say(
    '## Uncommon shared names',
    '',
    `${nameClasses.uncommon.length} of Bungee's distinctive names occur in fewer than ${COMMON} reference projects and are not library or Apple names. One shared name is not a copy; many names shared with one file would be. ${topNames.length < nameClasses.uncommon.length ? `The ${topNames.length} rarest and longest are listed; all are in the JSON.` : 'All are listed.'}`,
    '',
  );
  if (topNames.length) {
    say('| Name | Where in Bungee | Projects | Files | For example |', '| --- | --- | ---: | ---: | --- |');
    for (const nm of topNames) say(`| ${code(nm.text)} | ${code(nm.where)} | ${nm.repos} | ${nm.files} | ${code(nm.examples[0])} |`);
    say('');
  }
  const others = wording.filter((w) => !w.licence);
  const shown = others.slice(0, Math.max(60, flaggedWording.length));
  say(
    '## Comments and wording found in the references',
    '',
    `${wording.length} of Bungee's ${units.length} comment and wording pieces occur in a reference text file. ${licenceText.length} of them are licence text and are not listed here. ${count(flaggedWording.length, 'passes', 'pass')} the threshold. Flagged matches come first, then the rest by length.${others.length > shown.length ? ` The first ${shown.length} of ${others.length} are listed; all are in the JSON.` : ''}`,
    '',
  );
  if (shown.length) {
    say('| Bungee text (folded) | Kind | Where in Bungee | Projects | Files | For example |', '| --- | --- | --- | ---: | ---: | --- |');
    for (const w of shown) say(`| ${w.flagged ? '**flagged** ' : ''}${cell(short(w.text, 90))} | ${w.sources.join(', ')} | ${code(w.where[0])} | ${w.repos} | ${w.files} | ${code(w.examples[0])} |`);
    say('');
  }
  say('## Human review', '', review, '');
  writeFileSync(reportPath, lines.join('\n'));
  console.log(`Wrote ${reportPath.slice(root.length + 1)} and ${jsonPath.slice(root.length + 1)} in ${Math.floor(seconds)} s.`);
} else console.log(`Wrote ${jsonPath.slice(root.length + 1)} (partial run: no report) in ${Math.floor(seconds)} s.`);

if (concerns.length) {
  console.log(`${count(concerns.length, 'match is a concern', 'matches are concerns')}: review ${concerns.length === 1 ? 'it' : 'them'}.`);
  process.exitCode = 1;
} else console.log(`Pass: ${count(findings.length, 'match passes', 'matches pass')} a threshold, all reviewed as expected.`);
