// Entry point for the bungee command.

import { main } from './index';

declare const BUNGEE_VERSION: string;

main(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  env: process.env,
  version: typeof BUNGEE_VERSION === 'string' ? BUNGEE_VERSION : 'dev',
}).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
