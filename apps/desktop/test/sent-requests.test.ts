import { describe, expect, it } from 'vitest';
import { SentRequests } from '../src/main/sent-requests';

describe('who started the task', () => {
  it('is the request with the task’s words, not a steer sent a moment later from somewhere else', () => {
    const s = new SentRequests<string, { spoken?: boolean }>();
    s.add('fill in the sign-up form', 'bar', { spoken: true });
    s.add('use my work email', 'connected agent', {});
    expect(s.starter('fill in the sign-up form')).toEqual({ text: 'fill in the sign-up form', from: 'bar', how: { spoken: true } });
  });

  it('is the older of two requests with the same words', () => {
    const s = new SentRequests<string, { spoken?: boolean }>();
    s.add('open chrome', 'command line', {});
    s.add('open chrome', 'bar', {});
    expect(s.starter('open chrome')?.from).toBe('command line');
  });

  it('is no one once the request has been answered, or for a task no request here started', () => {
    const s = new SentRequests<string, { spoken?: boolean }>();
    const done = s.add('scroll down', 'bar', {});
    done();
    done();
    expect(s.starter('scroll down')).toBeNull();
    expect(s.starter('a single step from a connected agent')).toBeNull();
  });
});
