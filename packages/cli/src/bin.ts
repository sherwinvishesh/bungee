// Entry point for the bungee command.

import { main } from './index';

declare const BUNGEE_VERSION: string;

/** Reads one secret: from a pipe as is, or from the keyboard with echo off. Never from the arguments. */
function readSecret(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      input.on('data', (c: Buffer) => chunks.push(c));
      input.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      input.on('error', reject);
    });
  }
  process.stderr.write(prompt);
  return new Promise((resolve) => {
    let typed = '';
    input.setRawMode(true);
    input.resume();
    const done = (value: string) => {
      input.setRawMode(false);
      input.pause();
      input.off('data', onData);
      process.stderr.write('\n');
      resolve(value);
    };
    const onData = (c: Buffer) => {
      for (const ch of c.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done(typed);
        if (ch === '\u0003') return done('');
        if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
        else if (ch >= ' ') typed += ch;
      }
    };
    input.on('data', onData);
  });
}

/** One line from the person at the keyboard. With no keyboard there is nobody to ask. */
function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY) return Promise.resolve('');
  process.stderr.write(question);
  return new Promise((resolve) => {
    let line = '';
    const onData = (c: Buffer) => {
      line += c.toString('utf8');
      const nl = line.indexOf('\n');
      if (nl < 0) return;
      process.stdin.off('data', onData);
      process.stdin.pause();
      resolve(line.slice(0, nl));
    };
    process.stdin.resume();
    process.stdin.on('data', onData);
  });
}

main(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  env: process.env,
  version: typeof BUNGEE_VERSION === 'string' ? BUNGEE_VERSION : 'dev',
  readSecret,
  self: process.argv[1],
  stdio: { input: process.stdin, output: process.stdout },
  ...(process.stdin.isTTY ? { ask } : {}),
  tty: Boolean(process.stderr.isTTY),
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
).finally(() => {
  // Every command has finished its work by now (bungee mcp included: it returns when its
  // input ends). Normally Node exits by itself; if a connection or timer were left open,
  // this ends it anyway, after output has had time to drain, so a command never hangs.
  setTimeout(() => process.exit(), 2000).unref();
});
