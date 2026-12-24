/**
 * @fileoverview The work of reading and showing a long text of DWD's forecasters: it grows in step with the length,
 * whatever the text is made of. The texts come from outside, and a file of up to 5 MB is read.
 * @module tests/integration/outlook.int.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getOutlook } from '@/mcp-server/tools/definitions/get-outlook.tool.js';
import { GROWTH_FACTOR, IN_STEP } from '../helpers/cpu-growth.js';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import { BULLETIN_FILES, textAnswer } from '../helpers/outlook-files.js';

const dwd = useFakeDwd();
beforeAll(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T09:00:00Z'), toFake: ['Date'] });
});
afterAll(() => {
  vi.useRealTimers();
});

const HOUR_MS = 3_600_000;
const ROUNDS = 5;
/** Characters. The large text is 8 times this, below the 5 MB that are read of a file. */
const SMALL = 240_000;

/** The least CPU time of several calls that each load the file anew, both sections of it. */
async function cpuOf(text: string): Promise<number> {
  const micros: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    // No copy is kept for so long.
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    dwd.answer(BULLETIN_FILES.shortRange, textAnswer(text));
    const before = process.threadCpuUsage();
    const { isError } = await runToolContract(getOutlook, {
      scope: 'germany_short_range',
      sections: ['headline', 'details'],
    });
    const { system, user } = process.threadCpuUsage(before);
    expect(isError).toBeFalsy();
    micros.push(system + user);
  }
  return Math.min(...micros);
}

const HEADING = '\nHeading\n--------------------\nDetails';

describe('the work grows in step', () => {
  it.each([
    ['text 1', (size: number) => `a\nb\n${'-'.repeat(size)}x`],
    ['text 2', (size: number) => `a\nb\n----------${' '.repeat(size)}x`],
    ['text 3', (size: number) => 'a\nHeading\n----------\n'.repeat(size / 20)],
    ['text 4', (size: number) => `${'WODL45 DWHA '.repeat(size / 12)}x`],
    ['text 5', (size: number) => `a${HEADING}${'`'.repeat(size)}`],
    ['text 6', (size: number) => `a${HEADING}${runsOf('`', size)}`],
    ['text 7', (size: number) => `a${'\r\r\nb'.repeat(size / 4)}${HEADING}`],
    ['text 8', (size: number) => `${' \r\n'.repeat(size / 3)}a${HEADING}`],
    ['text 9', (size: number) => `a${' \r\n'.repeat(size / 3)}b${HEADING}`],
    ['text 10', (size: number) => `a${' \r\n'.repeat(size / 3)}${HEADING}`],
    ['text 11', (size: number) => `a${HEADING}${' \r\n'.repeat(size / 3)}`],
  ])('with %s', async (_what, build) => {
    const small = await cpuOf(build(SMALL));
    expect((await cpuOf(build(SMALL * GROWTH_FACTOR))) / small).toBeLessThan(IN_STEP);
  });
});

/** Runs of 1, 2, 3 and more, `size` characters in all. */
function runsOf(mark: string, size: number): string {
  let text = '';
  for (let length = 1; text.length < size; length++) text += `${mark.repeat(length)} `;
  return text;
}
