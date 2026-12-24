/**
 * @fileoverview How the work of a function grows with the size of its input, in CPU time of the thread. Waiting and
 * other processes don't count, so the figure does not depend on how busy the machine is.
 * @module tests/helpers/cpu-growth
 */

const ROUNDS = 5;

/** Long enough that the resolution of the clock does not show. */
const MIN_BASE_MICROS = 2000;

function cpuMicros(run: () => void, times: number): number {
  const before = process.threadCpuUsage();
  for (let index = 0; index < times; index++) run();
  const { system, user } = process.threadCpuUsage(before);
  return system + user;
}

/** The least disturbed of several rounds. */
function leastCpuMicros(run: () => void, times: number): number {
  return Math.min(...Array.from({ length: ROUNDS }, () => cpuMicros(run, times)));
}

/** How many times larger the second input is. */
export const GROWTH_FACTOR = 8;

/** Below this, the work counts as growing in step with the input. */
export const IN_STEP = 20;

/**
 * How many times more CPU time an input {@link GROWTH_FACTOR} times as large takes. Compare it with {@link IN_STEP}.
 * @param build the input of a size
 */
export function cpuGrowth(
  run: (text: string) => void,
  build: (size: number) => string,
  size = 2000,
): number {
  const small = build(size);
  const large = build(size * GROWTH_FACTOR);
  let times = 1;
  while (cpuMicros(() => run(small), times) < MIN_BASE_MICROS) times *= 2;
  return leastCpuMicros(() => run(large), times) / leastCpuMicros(() => run(small), times);
}
