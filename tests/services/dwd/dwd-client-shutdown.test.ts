/**
 * @fileoverview The DWD client after `disposeDwdClient`. It stays shut for the rest of the process, so this has a file
 * of its own.
 * @module tests/services/dwd/dwd-client-shutdown.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { expect, it, vi } from 'vitest';
import { type DwdRequest, disposeDwdClient, fetchDwd } from '@/services/dwd/dwd-client.js';
import { listSourceStatus } from '@/services/dwd/source-status.js';
import { delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const request = (source: DwdRequest<string>['source']): DwdRequest<string> => ({
  limit: 'text_file',
  parse: (body) => body.utf8(),
  path: '/file',
  source,
});

it('ends what waits in a queue, refuses what comes later, and lets a request in flight end', async () => {
  const refused = { code: JsonRpcErrorCode.RequestCancelled };
  dwd.answer(
    'opendata.dwd.de/file',
    delayed(500, new Response('text')),
    delayed(500, new Response()),
  );
  dwd.answer('cdc.dwd.de/file', never, never);
  const call = (source: DwdRequest<string>['source']) => {
    const own = startCall();
    return { ...own, result: track(fetchDwd(request(source), own.deadline)) };
  };
  const running = [call('reports'), call('uv')];
  const stuck = [call('measurements'), call('inventory')];
  const waitingForHost = call('pollen');
  const waitingForPlace = call('radar');
  await pass(0);
  expect(dwd.sent).toHaveLength(4);

  disposeDwdClient();
  await pass(0);
  expect(waitingForHost.result.error).toMatchObject(refused);
  expect(waitingForPlace.result.error).toMatchObject(refused);

  const later = call('forecast_points');
  await pass(0);
  expect(later.result.error).toMatchObject(refused);

  await pass(500);
  expect(running[0]?.result.value).toBe('text');
  for (const { cancel } of stuck) cancel();
  await pass(40_000);
  expect(dwd.sent).toHaveLength(4);
  expect(vi.getTimerCount()).toBe(0);
  expect(listSourceStatus().filter(({ lastFailure }) => lastFailure)).toEqual([]);
});
