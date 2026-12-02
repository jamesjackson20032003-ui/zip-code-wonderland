import { describe, expect, it } from 'vitest';
import { UnitMotion } from './unitMotion';

describe('confirmed multiplayer waypoint playback', () => {
  it('moves between browser frames with an unchanged simulation tick', () => {
    const motion = new UnitMotion();
    motion.sample('d1', 1, 1000, { x: 0, y: 0 });
    motion.sample('d1', 2, 1100, { x: 10, y: 0 });
    expect(motion.sample('d1', 2, 1150, { x: 10, y: 0 }).x).toBe(5);
    expect(motion.sample('d1', 2, 1175, { x: 10, y: 0 }).x).toBe(7.5);
  });
  it('follows confirmed bends instead of cutting across the route', () => {
    const motion = new UnitMotion();
    motion.sample('d1', 1, 1000, { x: 0, y: 0 });
    motion.sample('d1', 2, 1100, { x: 10, y: 10 }, [{ x: 0, y: 10 }, { x: 10, y: 10 }]);
    expect(motion.sample('d1', 2, 1150, { x: 10, y: 10 })).toMatchObject({ x: 0, y: 10 });
  });
  it('stops at the last confirmed position during a pause or network stall', () => {
    const motion = new UnitMotion();
    motion.sample('d1', 1, 1000, { x: 0, y: 0 });
    motion.sample('d1', 2, 1100, { x: 10, y: 0 });
    expect(motion.sample('d1', 2, 9000, { x: 10, y: 0 })).toMatchObject({ x: 10, y: 0 });
  });
  it('uses only the confirmed part of a division or transport grid route', () => {
    const motion = new UnitMotion();
    motion.sampleGrid('d1', 1, 1000, 0, 10);
    motion.sampleGrid('d1', 2, 1100, 11, 10, [0, 10, 11, 12], 2);
    expect(motion.sampleGrid('d1', 2, 1150, 11, 10)).toMatchObject({ x: 0.5, y: 1.5 });
    expect(motion.sampleGrid('d1', 2, 9000, 11, 10)).toMatchObject({ x: 1.5, y: 1.5 });
  });
  it('does not jump when multiple ticks arrive together', () => {
    const motion = new UnitMotion();
    motion.sample('d1', 1, 1000, { x: 0, y: 0 });
    expect(motion.sample('d1', 8, 1100, { x: 14, y: 0 }).x).toBe(0);
    expect(motion.sample('d1', 8, 1150, { x: 14, y: 0 }).x).toBe(7);
  });
  it('clears tracks on a new world, rewind, and removal', () => {
    const motion = new UnitMotion(), world = {};
    motion.begin(world, 10);
    motion.sample('d1', 10, 1000, { x: 0, y: 0 });
    motion.begin(world, 1);
    expect(motion.sample('d1', 1, 1100, { x: 10, y: 0 }).x).toBe(10);
    motion.retain(new Set());
    expect(motion.sample('d1', 1, 1150, { x: 20, y: 0 }).x).toBe(20);
    motion.begin({}, 1);
    expect(motion.sample('d1', 1, 1200, { x: 30, y: 0 }).x).toBe(30);
  });
  it('renders immediately with reduced motion and never mutates input', () => {
    const motion = new UnitMotion(), point = Object.freeze({ x: 10, y: 0 });
    motion.sample('d1', 1, 1000, { x: 0, y: 0 });
    expect(motion.sample('d1', 2, 0, point)).toEqual(point);
  });
});