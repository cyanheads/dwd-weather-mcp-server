/**
 * @fileoverview Requests to DWD's map servers and the check of every row that comes back. The servers ignore what they
 * don't know and answer unfiltered, so a request is compared here parameter by parameter.
 * @module tests/services/dwd/wfs.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it } from 'vitest';
import { listSourceStatus } from '@/services/dwd/source-status.js';
import {
  allOf,
  anyOf,
  atLeast,
  atMost,
  between,
  type Column,
  containsPoint,
  equals,
  fetchFeatures,
  fetchRadarSteps,
  fetchRows,
  noneOf,
  oneOf,
  type WfsFilter,
  type WfsQuery,
} from '@/services/dwd/wfs.js';
import {
  crlf,
  csvAnswer,
  dataMissingRefusal,
  featuresAnswer,
  htmlPage,
  timeRefusal,
  wfsRefusal,
  wmsRefusal,
} from '../../helpers/dwd-answers.js';
import { never, noConnection, type SentRequest, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall, type TestCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const CDC = 'cdc.dwd.de/geoserver/CDC/ows';
const MAPS = 'maps.dwd.de/geoserver/dwd/ows';
const BACKUP = 'brz-maps.dwd.de/geoserver/dwd/ows';
const RADAR = 'maps.dwd.de/geoserver/dwd/wms';

const started: TestCall[] = [];
const call = (): TestCall => {
  const own = startCall();
  started.push(own);
  return own;
};

afterEach(async () => {
  for (const { cancel } of started.splice(0)) cancel();
  await pass(0);
});

/** Daily maxima of one station, or of those that `filter` names. */
const maxima = (
  filter: WfsFilter = equals('SDO_CODE', '3426'),
): WfsQuery<'SDO_CODE' | 'WERT' | 'ZEITSTEMPEL'> => ({
  columns: ['SDO_CODE', 'ZEITSTEMPEL', 'WERT'],
  filter,
  layer: 'CDC:OBS_DEU_P1D_T2M_X',
  source: 'measurements',
  unit: '°C',
});

const HEADER = 'FID,SDO_CODE,SDO_NAME,ZEITSTEMPEL,WERT,EINHEIT';
const MUSKAU = 'OBS_DEU_P1D_T2M_X.1.3203,3426,"Muskau, Bad",2026-06-28T00:00:00,41.5,°C';
const COSCHEN = 'OBS_DEU_P1D_T2M_X.1.3202,6170,Neißemünde-Coschen,2026-06-28T00:00:00,41.7,°C';

/** Reads all rows of a query from the answers registered before. */
function rowsOf<C extends Column>(query: WfsQuery<C>) {
  return track(fetchRows(query, (rows) => [...rows], call().deadline));
}

const parametersOf = (sent: SentRequest | undefined) =>
  Object.fromEntries(sent?.url.searchParams ?? []);

const changed = (message: string, data = {}) => ({
  code: JsonRpcErrorCode.SerializationError,
  data: { ...data, reason: 'upstream_changed', source: 'measurements' },
  message: `Station measurements: ${message}`,
});

describe('filters', () => {
  const day = new Date('2026-06-28T00:00:00.000Z');

  it.each([
    ['equals', equals('SDO_CODE', '1443'), "SDO_CODE='1443'"],
    ['equals with a number', equals('WARNCELLID', 708_311_002), 'WARNCELLID=708311002'],
    ['oneOf', oneOf('SDO_CODE', ['1443', 5792]), "SDO_CODE IN ('1443',5792)"],
    ['noneOf', noneOf('SDO_CODE', [5792, 7325]), 'NOT (SDO_CODE IN (5792,7325))'],
    [
      'between',
      between('ZEITSTEMPEL', day, new Date('2026-12-24T23:50:00.123Z')),
      'ZEITSTEMPEL BETWEEN 2026-06-28T00:00:00Z AND 2026-12-24T23:50:00Z',
    ],
    ['atLeast', atLeast('WERT', 37.5), 'WERT>=37.5'],
    ['atMost', atMost('WERT', -30), 'WERT<=-30'],
    [
      'containsPoint, latitude first',
      containsPoint('SHAPE', 47.995, 7.85),
      'INTERSECTS(SHAPE,POINT(47.995 7.85))',
    ],
    ['allOf', allOf(equals('LANGUAGE', 'de'), atLeast('WERT', 1)), "(LANGUAGE='de') AND (WERT>=1)"],
    ['anyOf', anyOf(atLeast('WERT', 1), atMost('WERT', 0)), '(WERT>=1) OR (WERT<=0)'],
    [
      'parts of parts',
      allOf(equals('A', 1), anyOf(equals('B', 2), equals('B', 3))),
      '(A=1) AND ((B=2) OR (B=3))',
    ],
  ])('%s', (_name, filter, cql) => {
    expect(filter.cql).toBe(cql);
  });

  it('keep a quote inside the value it belongs to', () => {
    expect(equals('NAME', "x' OR '1'='1").cql).toBe("NAME='x'' OR ''1''=''1'");
    expect(oneOf('NAME', ["a'", 'b']).cql).toBe("NAME IN ('a''','b')");
    expect(atMost('NAME', "'").cql).toBe("NAME<=''''");
  });

  it('refuse an empty list of values, which would be no condition', () => {
    expect(() => oneOf('SDO_CODE', [])).toThrow('A filter on SDO_CODE needs at least one value.');
    expect(() => noneOf('SDO_CODE', [])).toThrow('A filter on SDO_CODE needs at least one value.');
  });
});

describe('a request for rows', () => {
  it('names the layer, the filter and each column once, those to be checked included', async () => {
    dwd.answer(CDC, csvAnswer(HEADER, MUSKAU));
    rowsOf(maxima());
    await pass(0);
    expect(dwd.sent[0]?.request.method).toBe('GET');
    expect(parametersOf(dwd.sent[0])).toEqual({
      CQL_FILTER: "SDO_CODE='3426'",
      outputFormat: 'csv',
      propertyName: 'SDO_CODE,ZEITSTEMPEL,WERT,EINHEIT',
      request: 'GetFeature',
      service: 'WFS',
      typeNames: 'CDC:OBS_DEU_P1D_T2M_X',
      version: '2.0.0',
    });
  });

  it('asks for the columns of its filter even when the caller did not', async () => {
    dwd.answer(CDC, csvAnswer('LANGUAGE,OBSERVING_FACILITY_CODE', 'de,1443'));
    const rows = rowsOf({
      columns: ['OBSERVING_FACILITY_CODE'],
      filter: equals('LANGUAGE', 'de'),
      layer: 'CDC:WMDR_REPORT_FACILITY_LOCATION_I18N',
      source: 'station_locations',
    });
    await pass(0);
    expect(parametersOf(dwd.sent[0]).propertyName).toBe('OBSERVING_FACILITY_CODE,LANGUAGE');
    expect(rows.value).toEqual([{ LANGUAGE: 'de', OBSERVING_FACILITY_CODE: '1443' }]);
  });

  it('carries the order and the number of rows', async () => {
    dwd.answer(CDC, csvAnswer(HEADER), csvAnswer(HEADER));
    rowsOf({ ...maxima(), count: 50, sortBy: [{ column: 'WERT', descending: true }] });
    rowsOf({ ...maxima(), sortBy: [{ column: 'WERT' }, { column: 'SDO_CODE', descending: true }] });
    await pass(0);
    expect(parametersOf(dwd.sent[0])).toMatchObject({ count: '50', sortBy: 'WERT D' });
    expect(parametersOf(dwd.sent[1])).toMatchObject({ sortBy: 'WERT A,SDO_CODE D' });
    expect(parametersOf(dwd.sent[1])).not.toHaveProperty('count');
  });

  it('goes without a filter and a unit where there is none', async () => {
    dwd.answer(MAPS, csvAnswer('FID,FID,NAME', 'x.1,44,Bodensee'));
    const rows = rowsOf({
      columns: ['FID', 'NAME'],
      layer: 'dwd:Warngebiete_Binnenseen',
      source: 'waters',
    });
    await pass(0);
    expect(parametersOf(dwd.sent[0])).toEqual({
      outputFormat: 'csv',
      propertyName: 'FID,NAME',
      request: 'GetFeature',
      service: 'WFS',
      typeNames: 'dwd:Warngebiete_Binnenseen',
      version: '2.0.0',
    });
    expect(rows.value).toEqual([{ FID: 'x.1', NAME: 'Bodensee' }]);
  });

  it('is a form when its filter is longer than 1,000 characters, with the same fields', async () => {
    const name = (length: number) => 'x'.repeat(length - "NAME=''".length);
    const [longest, longer] = [equals('NAME', name(1000)), equals('NAME', name(1001))];
    expect([longest.cql.length, longer.cql.length]).toEqual([1000, 1001]);
    dwd.answer(MAPS, csvAnswer('NAME'), csvAnswer('NAME'));
    for (const filter of [longest, longer]) {
      rowsOf({ columns: ['NAME'], filter, layer: 'dwd:Uv_Stationen', source: 'uv_towns' });
    }
    await pass(0);
    const [asAddress, asForm] = dwd.sent;
    expect(asAddress?.request.method).toBe('GET');
    expect(asForm?.request.method).toBe('POST');
    expect(asForm?.url.search).toBe('');
    expect(Object.fromEntries(new URLSearchParams(await asForm?.request.text()))).toEqual({
      ...parametersOf(asAddress),
      CQL_FILTER: longer.cql,
    });
  });
});

describe('the rows of an answer', () => {
  it('are read by name, in whatever order the layer sends its columns', async () => {
    dwd.answer(
      CDC,
      csvAnswer('WERT,EINHEIT,ZEITSTEMPEL,SDO_CODE', '41.5,°C,2026-06-28T00:00:00,3426'),
    );
    const rows = rowsOf(maxima());
    await pass(0);
    expect(rows.value).toEqual([
      { EINHEIT: '°C', SDO_CODE: '3426', WERT: '41.5', ZEITSTEMPEL: '2026-06-28T00:00:00' },
    ]);
  });

  it('may be none: a header alone is an empty result', async () => {
    dwd.answer(CDC, csvAnswer(HEADER));
    const rows = rowsOf(maxima());
    await pass(0);
    expect(rows).toMatchObject({ status: 'resolved', value: [] });
  });

  it('come to parse one by one, not as a list', async () => {
    dwd.answer(CDC, csvAnswer(HEADER, MUSKAU, MUSKAU));
    const seen: string[] = [];
    const rows = track(
      fetchRows(
        maxima(),
        (each) => {
          for (const { WERT } of each) seen.push(WERT);
          return seen.length;
        },
        call().deadline,
      ),
    );
    await pass(0);
    expect(rows.value).toBe(2);
    expect(seen).toEqual(['41.5', '41.5']);
  });

  const MUSKAU_BY_NAME = allOf(equals('SDO_CODE', '3426'), equals('SDO_NAME', 'Muskau, Bad'));

  it.each([
    ['of another station', maxima(), COSCHEN, '6170', 'SDO_CODE'],
    [
      'of none of the stations',
      maxima(oneOf('SDO_CODE', [1443, 3426])),
      COSCHEN,
      '6170',
      'SDO_CODE',
    ],
    [
      'outside one part of a filter',
      maxima(MUSKAU_BY_NAME),
      MUSKAU.replace('Muskau, Bad', 'Görlitz'),
      'Görlitz',
      'SDO_NAME',
    ],
    ['in another unit', maxima(), MUSKAU.replace('°C', 'K'), 'K', 'EINHEIT'],
    ['without a unit', maxima(), MUSKAU.replace('°C', ''), '', 'EINHEIT'],
  ])('are refused when the second is %s', async (_what, query, row, value, column) => {
    dwd.answer(CDC, csvAnswer(HEADER, MUSKAU, row));
    const rows = rowsOf(query);
    await pass(0);
    expect(rows.error).toMatchObject(
      changed(`a row has "${value}" in ${column}, which was not asked for.`, { column }),
    );
  });

  it('are taken from all stations and units that were asked for', async () => {
    dwd.answer(CDC, csvAnswer(HEADER, MUSKAU, COSCHEN));
    const rows = rowsOf(maxima(oneOf('SDO_CODE', [3426, '6170'])));
    await pass(0);
    expect(rows.value?.map(({ SDO_CODE }) => SDO_CODE)).toEqual(['3426', '6170']);
  });

  it('are not checked against ranges and alternatives, which DWD alone decides', async () => {
    dwd.answer(CDC, csvAnswer(HEADER, MUSKAU));
    const rows = rowsOf(
      maxima(anyOf(equals('SDO_CODE', '1'), allOf(atLeast('WERT', 41), noneOf('WERT', [42])))),
    );
    await pass(0);
    expect(rows.value).toHaveLength(1);
  });

  it('are refused when one meets only the second of two conditions on a column', async () => {
    dwd.answer(CDC, csvAnswer(HEADER, COSCHEN));
    const rows = rowsOf(
      maxima(allOf(equals('SDO_CODE', '3426'), oneOf('SDO_CODE', ['3426', '6170']))),
    );
    await pass(0);
    expect(rows.status).toBe('rejected');
  });

  it.each([
    ['SDO_CODE', HEADER.replace('SDO_CODE', 'STATIONS_ID')],
    ['EINHEIT', HEADER.replace(',EINHEIT', '')],
  ])('are refused when the column %s is missing, even without rows', async (column, header) => {
    dwd.answer(CDC, csvAnswer(header));
    const rows = rowsOf(maxima());
    await pass(0);
    expect(rows.error).toMatchObject(changed(`the column ${column} is missing.`, { column }));
  });

  it('are refused when the last line has no line break', async () => {
    dwd.answer(CDC, new Response(crlf(HEADER, MUSKAU, MUSKAU).slice(0, -2)));
    const rows = rowsOf(maxima());
    await pass(0);
    expect(rows.error).toMatchObject(changed('the table is cut off.'));
  });

  it('are not there when the map server refuses', async () => {
    dwd.answer(CDC, wfsRefusal());
    const rows = rowsOf(maxima());
    await pass(0);
    expect(rows.error).toMatchObject(
      changed("DWD's map server refused the request (InvalidParameterValue).", {
        exceptionCode: 'InvalidParameterValue',
      }),
    );
  });
});

describe('the host of a request', () => {
  const ofLayer = (layer: 'dwd:Uv_Stationen' | 'dwd:VG250_Gemeinden') =>
    rowsOf({ columns: ['NAME'], layer, source: 'places' });

  it('is the backup too when the first map server has not answered after 2 s', async () => {
    dwd.answer(MAPS, never);
    dwd.answer(BACKUP, csvAnswer('NAME', 'Freiburg-Ost'));
    const rows = ofLayer('dwd:Uv_Stationen');
    await pass(2000);
    expect(rows).toMatchObject({ settledAtMs: 2000, value: [{ NAME: 'Freiburg-Ost' }] });
    expect(dwd.sent[1]?.url.search).toBe(dwd.sent[0]?.url.search);
  });

  it('is never the backup for the municipalities, which it does not have', async () => {
    dwd.answer(MAPS, never, noConnection, csvAnswer('NAME', 'Freiburg im Breisgau'));
    ofLayer('dwd:VG250_Gemeinden');
    const failing = ofLayer('dwd:VG250_Gemeinden');
    await pass(14_000);
    expect(failing).toMatchObject({
      settledAtMs: 1000,
      value: [{ NAME: 'Freiburg im Breisgau' }],
    });
    expect(dwd.sent).toHaveLength(3);
  });

  it('is never the backup for the climate layers', async () => {
    dwd.answer(CDC, never, htmlPage(503), csvAnswer(HEADER, MUSKAU));
    rowsOf(maxima());
    const failing = rowsOf(maxima());
    await pass(14_000);
    expect(failing).toMatchObject({ settledAtMs: 1000, status: 'resolved' });
    expect(dwd.sent).toHaveLength(3);
  });
});

describe('the areas of a layer', () => {
  const query = {
    columns: ['NAME', 'WARNCELLID'],
    filter: equals('WARNCELLID', 708_311_002),
    layer: 'dwd:Warngebiete_Gemeinden',
    source: 'places',
  } as const satisfies WfsQuery<'NAME' | 'WARNCELLID'>;
  const FREIBURG = { NAME: 'Freiburg-Ost', WARNCELLID: 708_311_002 };
  const ring = [
    [7.85, 47.99],
    [7.86, 47.99],
    [7.86, 48],
    [7.85, 47.99],
  ];

  const areasOf = (more: { readonly geometry?: 'SHAPE' } = {}) =>
    track(fetchFeatures({ ...query, ...more }, (features) => [...features], call().deadline));

  it('come as GeoJSON, with their outline only when it was named', async () => {
    dwd.answer(MAPS, featuresAnswer({ properties: FREIBURG }));
    const areas = areasOf();
    await pass(0);
    expect(parametersOf(dwd.sent[0])).toEqual({
      CQL_FILTER: 'WARNCELLID=708311002',
      outputFormat: 'application/json',
      propertyName: 'NAME,WARNCELLID',
      request: 'GetFeature',
      service: 'WFS',
      typeNames: 'dwd:Warngebiete_Gemeinden',
      version: '2.0.0',
    });
    expect(areas.value).toEqual([{ geometry: null, properties: FREIBURG }]);

    dwd.answer(MAPS, featuresAnswer({ properties: FREIBURG }));
    areasOf({ geometry: 'SHAPE' });
    await pass(0);
    expect(parametersOf(dwd.sent[1]).propertyName).toBe('NAME,WARNCELLID,SHAPE');
  });

  it.each([
    ['Point', [7.85, 47.99]],
    ['Polygon', [ring, ring]],
    ['MultiPolygon', [[ring], [ring, ring]]],
  ])('keep the outline of a %s as it was sent', async (type, coordinates) => {
    dwd.answer(MAPS, featuresAnswer({ geometry: { coordinates, type }, properties: FREIBURG }));
    const areas = areasOf({ geometry: 'SHAPE' });
    await pass(0);
    expect(areas.value?.[0]?.geometry).toEqual({ coordinates, type });
  });

  it('may be none', async () => {
    dwd.answer(MAPS, featuresAnswer());
    const areas = areasOf();
    await pass(0);
    expect(areas).toMatchObject({ status: 'resolved', value: [] });
  });

  it('may have a null where a value is missing, but not leave the column out', async () => {
    dwd.answer(MAPS, featuresAnswer({ properties: { ...FREIBURG, NAME: null } }));
    const withNull = areasOf();
    await pass(0);
    expect(withNull.value?.[0]?.properties.NAME).toBeNull();

    dwd.answer(MAPS, featuresAnswer({ properties: { WARNCELLID: 708_311_002 } }));
    const without = areasOf();
    await pass(0);
    expect(without.error).toMatchObject({
      data: { column: 'NAME', reason: 'upstream_changed', source: 'places' },
      message: 'Municipalities and their warning cells: the column NAME is missing.',
    });
  });

  it('are refused when one of them was not asked for', async () => {
    const other = { NAME: 'Freiburg-West', WARNCELLID: 708_311_001 };
    dwd.answer(MAPS, featuresAnswer({ properties: FREIBURG }, { properties: other }));
    const areas = areasOf();
    await pass(0);
    expect(areas.error).toMatchObject({
      data: { column: 'WARNCELLID', reason: 'upstream_changed' },
      message:
        'Municipalities and their warning cells: a row has "708311001" in WARNCELLID, which was not asked for.',
    });
  });

  it.each([
    ['cut off', '{"type":"FeatureCollection","features":[{"type":"Feature","geome'],
    ['no collection', '{"type":"FeatureCollection"}'],
    ['a list', '[]'],
    [
      'an outline that is no area',
      '{"features":[{"geometry":{"coordinates":1,"type":"Point"},"properties":{}}]}',
    ],
  ])('are refused when the JSON is %s', async (_what, body) => {
    dwd.answer(MAPS, new Response(body));
    const areas = areasOf();
    await pass(0);
    expect(areas.error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed' },
      message: 'Municipalities and their warning cells: the answer could not be read.',
    });
  });
});

describe('the steps of the rain radar', () => {
  const step = (time: string, value: number | null) => ({
    properties: {
      REFERENCE_TIME: '2026-12-24T04:55:00Z',
      RV_ANALYSIS: value,
      TIME: `2026-12-24T${time}:00Z`,
    },
  });
  const stepsAt = () => {
    const own = call();
    const steps = track(
      fetchRadarSteps(
        {
          from: new Date('2026-12-24T04:00:00.000Z'),
          latitude: 47.995,
          longitude: 7.85,
          to: new Date('2026-12-24T07:00:00.000Z'),
        },
        (all) => all.map(({ properties }) => [properties.TIME, properties.RV_ANALYSIS]),
        own.deadline,
      ),
    );
    return { cancel: own.cancel, steps };
  };

  it('are asked for in the middle of 3 × 3 pixels around the point, latitude first', async () => {
    dwd.answer(RADAR, featuresAnswer(step('04:00', 0.076), step('04:05', null)));
    const { steps } = stepsAt();
    await pass(0);
    expect(parametersOf(dwd.sent[0])).toEqual({
      bbox: '47.99000,7.84500,48.00000,7.85500',
      crs: 'EPSG:4326',
      feature_count: '60',
      height: '3',
      i: '1',
      info_format: 'application/json',
      j: '1',
      layers: 'dwd:Radar_rv_product_1x1km_ger',
      query_layers: 'dwd:Radar_rv_product_1x1km_ger',
      request: 'GetFeatureInfo',
      service: 'WMS',
      styles: '',
      time: '2026-12-24T04:00:00Z/2026-12-24T07:00:00Z',
      version: '1.3.0',
      width: '3',
    });
    expect(steps.value).toEqual([
      ['2026-12-24T04:00:00Z', 0.076],
      ['2026-12-24T04:05:00Z', null],
    ]);
  });

  it('are undefined when the radar does not have the time, which is no failure of DWD', async () => {
    dwd.answer(RADAR, timeRefusal());
    const { steps } = stepsAt();
    await pass(0);
    expect(steps.status).toBe('resolved');
    expect(steps.value).toBeUndefined();
    expect(listSourceStatus().find(({ source }) => source === 'radar')).not.toHaveProperty(
      'lastFailure',
    );
  });

  it('are empty, not undefined, when the answer has none', async () => {
    dwd.answer(RADAR, featuresAnswer());
    const { steps } = stepsAt();
    await pass(0);
    expect(steps).toMatchObject({ status: 'resolved', value: [] });
  });

  it('are asked for again after 8 s while DWD exchanges its files', async () => {
    dwd.answer(RADAR, dataMissingRefusal(), featuresAnswer(step('04:00', 0.2)));
    const { steps } = stepsAt();
    await pass(7999);
    expect(steps.status).toBe('pending');
    await pass(1);
    expect(steps.value).toEqual([['2026-12-24T04:00:00Z', 0.2]]);
  });

  it('are an upstream failure for any other refusal', async () => {
    dwd.answer(
      RADAR,
      wmsRefusal({ code: 'LayerNotDefined', text: 'Could not find layer dwd:Radar' }),
    );
    const { steps } = stepsAt();
    await pass(0);
    expect(steps.error).toMatchObject({
      data: { exceptionCode: 'LayerNotDefined', reason: 'upstream_changed', source: 'radar' },
      message: "Rain radar: DWD's map server refused the request (LayerNotDefined).",
    });
  });

  it('are refused without the time of the forecast behind them', async () => {
    dwd.answer(
      RADAR,
      featuresAnswer({ properties: { RV_ANALYSIS: 0.1, TIME: '2026-12-24T04:00:00Z' } }),
    );
    const { steps } = stepsAt();
    await pass(0);
    expect(steps.error).toMatchObject({
      message: 'Rain radar: the column REFERENCE_TIME is missing.',
    });
  });

  it('come from the first map server alone, which is the only one that has them', async () => {
    dwd.answer(RADAR, never);
    const { cancel, steps } = stepsAt();
    await pass(10_000);
    expect(dwd.sent).toHaveLength(1);
    cancel();
    await pass(0);
    expect(steps.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});
