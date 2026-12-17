import { describe, expect, it } from 'vitest';
import { MAX_PICTURE_BYTES, pictureView } from '../src/main/picture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe('the approval picture as the prompt shows it', () => {
  it('becomes a PNG data URL with the target in percent', () => {
    const v = pictureView('a1', { png: PNG, width: 400, height: 200, mark: { x: 100, y: 50, width: 40, height: 20 } });
    expect(v.id).toBe('a1');
    expect(v.src).toBe(`data:image/png;base64,${Buffer.from(PNG).toString('base64')}`);
    expect(v.ratio).toBe(2);
    expect(v.mark).toEqual({ left: 25, top: 25, width: 10, height: 10 });
  });

  it('keeps the mark inside the picture', () => {
    const v = pictureView('a1', { png: PNG, width: 100, height: 100, mark: { x: 90, y: -10, width: 50, height: 30 } });
    expect(v.mark).toEqual({ left: 90, top: 0, width: 10, height: 30 });
  });

  it('shows nothing for no picture, a non-PNG, an empty size or an oversized one', () => {
    const none = { id: 'a1', src: null, ratio: 1, mark: null };
    expect(pictureView('a1', null)).toEqual(none);
    expect(pictureView('a1', { png: new Uint8Array([0x3c, 0x73, 0x76, 0x67, 0, 0, 0, 0]), width: 10, height: 10, mark: null })).toEqual(none);
    expect(pictureView('a1', { png: PNG, width: 0, height: 10, mark: null })).toEqual(none);
    const big = new Uint8Array(MAX_PICTURE_BYTES + 1);
    big.set(PNG.slice(0, 8));
    expect(pictureView('a1', { png: big, width: 10, height: 10, mark: null })).toEqual(none);
  });

  it('drops a mark with no size', () => {
    expect(pictureView('a1', { png: PNG, width: 10, height: 10, mark: { x: 1, y: 1, width: 0, height: 4 } }).mark).toBeNull();
  });
});
