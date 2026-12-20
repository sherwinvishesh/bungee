// The exams (docs/v2/METHOD.md). Each is run once, after its round's fixes are frozen, and is
// not read before that. An examiner who has not seen the engine, the prompts or any failure
// wrote them.

import type { SceneTemplate } from '../types';
import { ZOO } from '../zoo';
import { EXAM_1 } from './exam-1';
import { EXAM_2 } from './exam-2';
import { EXAM_3 } from './exam-3';
import { FINAL } from './final';

export interface Exam {
  /** Six practice-app scenes, each with a seed no other run has used. */
  zoo: [id: string, seed: number][];
  /** Four tasks in real apps, then two that call for judgement. */
  own: SceneTemplate[];
}

export interface Job {
  t: SceneTemplate;
  seed: number;
}

export const EXAMS: Record<string, Exam> = { 1: EXAM_1, 2: EXAM_2, 3: EXAM_3, final: FINAL };

export function jobsOf(name: string): Job[] {
  const e = EXAMS[name];
  if (!e) throw new Error(`There is no exam called ${name}. They are: ${Object.keys(EXAMS).join(', ')}.`);
  const known = (id: string): SceneTemplate => {
    const t = ZOO.find((x) => x.id === id);
    if (!t) throw new Error('An exam names a scene that does not exist.');
    return t;
  };
  return [...e.zoo.map(([id, seed]) => ({ t: known(id), seed })), ...e.own.map((t) => ({ t, seed: 1 }))];
}
