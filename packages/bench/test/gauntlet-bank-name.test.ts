import { describe, expect, it } from 'vitest';
import { bankName } from '../gauntlet/bank';

describe('the folder a set of proven solutions is kept in', () => {
  it('names the behaviours while that is short, and leaves out those that change no screen', () => {
    expect(bankName()).toBe('steps');
    expect(bankName(['full-tree', 'whole-text', 'open-list'])).toBe('steps+full-tree+open-list');
  });

  it('stays a possible folder name with any number of behaviours, and tells the sets apart', () => {
    const many = Array.from({ length: 60 }, (_, i) => `behaviour-${i}`);
    expect(bankName(many).length).toBeLessThan(200);
    expect(bankName(many)).toBe(bankName(many));
    expect(bankName(many)).not.toBe(bankName(many.slice(1)));
  });
});
