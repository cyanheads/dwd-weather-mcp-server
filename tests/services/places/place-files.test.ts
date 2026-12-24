/**
 * @fileoverview The lists in `data/` are read again after a read that failed.
 * @module tests/services/places/place-files.test
 */

import { expect, it, vi } from 'vitest';
import { getPlaceIndex } from '@/services/places/place-index.js';

const { failure } = vi.hoisted(() => ({ failure: { next: undefined as Error | undefined } }));
vi.mock('node:fs/promises', async (original) => {
  const files = await original<typeof import('node:fs/promises')>();
  const readFile = (...input: Parameters<typeof files.readFile>) => {
    const { next } = failure;
    failure.next = undefined;
    return next ? Promise.reject(next) : files.readFile(...input);
  };
  return { ...files, readFile };
});

it('reads the lists again after a failure, and once after that', async () => {
  const error = new Error('EMFILE: too many open files');
  failure.next = error;
  await expect(getPlaceIndex()).rejects.toBe(error);
  const places = await getPlaceIndex();
  expect(places.names.size).toBeGreaterThan(10_000);
  expect(await getPlaceIndex()).toBe(places);
});
