import { afterEach, describe, expect, it } from 'vitest';
import { captureTileTracks, settleCapturedTracks } from '../src/core/theme';

const originalMatchMedia = window.matchMedia;
const originalGetComputedStyle = window.getComputedStyle;

afterEach(() => {
  document.body.replaceChildren();
  window.matchMedia = originalMatchMedia;
  window.getComputedStyle = originalGetComputedStyle;
});

function makeTrack(transform: string) {
  const track = document.createElement('div');
  track.className = 'tile-track';
  document.body.append(track);
  window.getComputedStyle = (() => ({ transform })) as unknown as typeof window.getComputedStyle;
  return track;
}

describe('tile motion settle', () => {
  it('captures a mid-peek transform and transitions it back to default', () => {
    const track = makeTrack('matrix(1, 0, 0, 1, 0, 240)');
    window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;

    const captured = captureTileTracks(track.parentElement, '.tile-track');
    expect(captured).toHaveLength(1);
    expect(settleCapturedTracks(captured)).toBe(420);
    expect(track.style.animation).toBe('none');
    expect(track.style.transform).toBe('none');
    expect(track.style.transition).toContain('420ms');
  });

  it('does not capture tracks already at the default face', () => {
    const track = makeTrack('matrix(1, 0, 0, 1, 0, 0)');
    window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;

    expect(captureTileTracks(track.parentElement, '.tile-track')).toEqual([]);
  });

  it('respects prefers-reduced-motion', () => {
    const track = makeTrack('matrix(1, 0, 0, 1, 0, 240)');
    window.matchMedia = (() => ({ matches: true })) as unknown as typeof window.matchMedia;

    expect(captureTileTracks(track.parentElement, '.tile-track')).toEqual([]);
  });
});
