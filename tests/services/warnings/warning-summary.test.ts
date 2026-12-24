/**
 * @fileoverview `getWarningSummary`, which other tools use to say whether a place has warnings: none, several, levels
 * the server does not know, and no answer at all when the file is too old to say.
 * @module tests/services/warnings/warning-summary.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WarningCell } from '@/services/places/place-index.js';
import { type CapInput, capAddress, capAnswer } from '../../helpers/cap-file.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

/** 10:00 in Germany. The files are written at 09:55 unless a test says otherwise. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** The two cells of Freiburg im Breisgau. */
const FREIBURG: WarningCell[] = ['708311001', '708311002'].map((id) => ({
  id,
  kind: 'quarter',
  name: id,
  population: 231_195,
}));
const [WEST = '', EAST = ''] = FREIBURG.map(({ id }) => id);

let summary: typeof import('@/services/warnings/warning-summary.js');
beforeEach(async () => {
  vi.resetModules();
  summary = await import('@/services/warnings/warning-summary.js');
});

async function ask(cells: readonly WarningCell[] = FREIBURG) {
  const call = track(summary.getWarningSummary(cells, startCall().deadline));
  await pass(0);
  return call;
}

/** Answers with these warnings. Those without areas are for Freiburg-West. */
async function summarize(...warnings: readonly CapInput[]) {
  dwd.answer(capAddress('EN'), capAnswer(warnings));
  return (await ask()).value;
}

const snapshotTime = new Date('2026-12-24T08:55:00Z');

describe('the summary for a place', () => {
  it('has a count of 0 and no level when nothing is in force there', async () => {
    const value = await summarize(
      { areas: [{ cells: ['805962004'] }], severity: 'Extreme' },
      { expires: '2026-12-24T10:00:00+01:00', severity: 'Extreme' },
      { severity: 'Extreme', status: 'Test' },
    );
    expect(value).toEqual({ count: 0, isOld: false, snapshotTime });
    expect(value).not.toHaveProperty('highestLevel');
  });

  it('counts each warning once and gives the highest level, wherever it stands', async () => {
    expect(
      await summarize(
        { areas: [{ cells: [WEST] }, { cells: [EAST] }], severity: 'Minor' },
        { areas: [{ cells: [EAST] }], severity: 'Severe' },
        { severity: 'Moderate' },
        { areas: [{ cells: ['805962004'] }], severity: 'Extreme' },
      ),
    ).toEqual({ count: 3, highestLevel: 3, isOld: false, snapshotTime });
  });

  it('counts a warning of a level it does not know, and gives the highest it knows', async () => {
    expect(await summarize({ severity: 'Unknown' })).toEqual({
      count: 1,
      isOld: false,
      snapshotTime,
    });
    // The file is fresh for 2 minutes.
    await pass(120_000);
    expect(await summarize({ severity: 'Unknown' }, { severity: 'Minor' })).toEqual({
      count: 2,
      highestLevel: 1,
      isOld: false,
      snapshotTime,
    });
  });

  it('judges a kept file by the time of each call, so that a warning ends in between', async () => {
    const value = await summarize({ expires: '2026-12-24T10:01:00+01:00' }, { expires: null });
    expect(value).toMatchObject({ count: 2 });
    await pass(60_000);
    expect((await ask()).value).toMatchObject({ count: 1 });
    expect(dwd.sent).toHaveLength(1);
  });
});

describe('a file that may lack newer warnings', () => {
  it.each([
    ['15 minutes old', '2026-12-24T08:45:00Z', false],
    ['a second older', '2026-12-24T08:44:59Z', true],
  ])('is one of %s', async (_, writtenAt, isOld) => {
    dwd.answer(capAddress('EN'), capAnswer([], { writtenAt }));
    expect((await ask()).value?.isOld).toBe(isOld);
  });

  it('is a kept one that could not be read again, however new', async () => {
    await summarize({});
    await pass(120_000);
    dwd.answer(capAddress('EN'), htmlPage(504), htmlPage(504));
    expect((await ask()).value).toEqual({
      count: 1,
      highestLevel: expect.any(Number),
      isOld: true,
      snapshotTime,
    });
  });
});

describe('no summary comes', () => {
  it.each([
    [
      'from a file over 60 minutes old',
      () => capAnswer([], { writtenAt: '2026-12-24T07:59:00Z' }),
      'warnings_out_of_date',
    ],
    ['when DWD cannot be read', () => htmlPage(504), 'upstream_unavailable'],
    [
      'from a file with a warning that cannot be read',
      () => capAnswer([{}, { without: ['severity'] }]),
      'upstream_changed',
    ],
  ])('%s', async (_what, answer, reason) => {
    dwd.answer(capAddress('EN'), answer());
    expect(await ask()).toMatchObject({ error: { data: { reason } }, status: 'rejected' });
  });
});
