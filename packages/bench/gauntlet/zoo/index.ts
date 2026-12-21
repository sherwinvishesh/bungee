import type { SceneTemplate } from '../types';
import { HARD_1 } from './hard-1';
import { MAC_1 } from './mac-1';
import { LIVE_1 } from './live-1';
import { REAL_1 } from './real-1';
import { SHELL_1 } from './shell-1';
import { WEB_1 } from './web-1';
import { WEB_2 } from './web-2';
import { WEB_3 } from './web-3';
import { WEB_4 } from './web-4';

export const ZOO: readonly SceneTemplate[] = [...WEB_1, ...WEB_2, ...WEB_3, ...WEB_4, ...MAC_1, ...SHELL_1, ...HARD_1, ...REAL_1, ...LIVE_1];
