// One bundle for both processes that start from Bungee's binary: Bungee itself
// and, with --playground, the practice app.

import { startPlayground } from '../playground/main';
import { startApp } from './app';

if (process.argv.includes('--playground')) startPlayground();
else startApp();
