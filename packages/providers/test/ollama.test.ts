import { describe, expect, it } from 'vitest';
import { thinkingBuild } from '../src/ollama';

describe('Ollama model builds', () => {
  // Measured here: qwen3-vl:2b (a thinking build) answers in a think block
  // first, while qwen3-vl:2b-instruct does not. The empty think prefill is
  // only right for the first kind; sending it to an instruct build broke its
  // structured replies.
  it('tells thinking builds from instruct builds', () => {
    expect(thinkingBuild('qwen3-vl:2b')).toBe(true);
    expect(thinkingBuild('qwen3:8b')).toBe(true);
    expect(thinkingBuild('Qwen3-VL:4B')).toBe(true);
    expect(thinkingBuild('qwen3-vl:2b-instruct')).toBe(false);
    expect(thinkingBuild('qwen3-vl:2b-Instruct-q4_K_M')).toBe(false);
    expect(thinkingBuild('llama3.2-vision:11b')).toBe(false);
    expect(thinkingBuild('gemma3:4b')).toBe(false);
  });
});
