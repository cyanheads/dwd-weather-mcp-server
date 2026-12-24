/**
 * @fileoverview What the codes of DWD's warnings mean. Expected values are those of DWD's "CAP DWD Profile" 2.1.14 and
 * its list of event codes, and, where a row says so, of warnings it issued in December 2026.
 * @module tests/services/warnings/warning-codes.test
 */

import { describe, expect, it } from 'vitest';
import {
  HAZARDS,
  hazardsOf,
  isHazardUnclear,
  isTestEvent,
  isWrittenInGermanOnly,
  kindOf,
  levelOf,
  unknownCodesOf,
  WARNING_EVENTS,
} from '@/services/warnings/warning-codes.js';

const KNOWN = {
  eventCode: '52',
  groups: ['WIND'],
  messageType: 'Alert',
  severity: 'Moderate',
  status: 'Actual',
  urgency: 'Immediate',
} as const;

describe('the level', () => {
  it.each([
    ['Minor', 1],
    ['Moderate', 2],
    ['Severe', 3],
    ['Extreme', 4],
    ['Unknown', undefined],
    ['minor', undefined],
    ['', undefined],
  ])('of %j is %s', (severity, level) => {
    expect(levelOf(severity)).toBe(level);
  });
});

describe('the kind', () => {
  it.each([
    ['Immediate', 'warning'],
    ['Future', 'watch'],
    ['Expected', undefined],
    ['Past', undefined],
  ])('of %j is %s', (urgency, kind) => {
    expect(kindOf(urgency)).toBe(kind);
  });
});

describe('the hazards', () => {
  it.each([
    [['WIND'], ['wind']],
    [['THUNDERSTORM'], ['thunderstorm']],
    [['RAIN'], ['rain']],
    [['HAIL'], ['hail']],
    [['SNOWFALL'], ['snow']],
    [['SNOWDRIFT'], ['snow']],
    [['SLIPPERINESS'], ['ice']],
    [['BLACK_ICE'], ['ice']],
    [['RIME_ICE'], ['ice']],
    [['FROST'], ['frost']],
    [['FOG'], ['fog']],
    [['THAW'], ['thaw']],
    [['HEAT'], ['heat']],
    [['UV'], ['uv']],
    [['TORNADO'], ['tornado']],
    [
      ['THUNDERSTORM', 'WIND', 'RAIN', 'HAIL'],
      ['thunderstorm', 'wind', 'rain', 'hail'],
    ],
    [
      ['SNOWDRIFT', 'WIND'],
      ['snow', 'wind'],
    ],
    [['SLIPPERINESS', 'BLACK_ICE'], ['ice']],
    [['VOLCANIC_ASH'], ['VOLCANIC_ASH']],
    [
      ['WIND', 'VOLCANIC_ASH'],
      ['wind', 'VOLCANIC_ASH'],
    ],
  ])('of the groups %j are %j', (groups, hazards) => {
    expect(hazardsOf({ groups })).toEqual(hazards);
  });

  it('cover every hazard a caller can ask for', () => {
    expect([...HAZARDS].sort()).toEqual(
      [
        'fog',
        'frost',
        'hail',
        'heat',
        'ice',
        'rain',
        'snow',
        'thaw',
        'thunderstorm',
        'tornado',
        'uv',
        'wind',
      ].sort(),
    );
  });

  it.each([
    ['11', ['wind']],
    ['58', ['wind']],
    ['63', ['rain']],
    ['248', ['heat']],
    ['246', ['uv']],
  ])('of a warning without a group come from its code %s: %j', (eventCode, hazards) => {
    expect(hazardsOf({ eventCode, groups: [] })).toEqual(hazards);
  });

  it('are none when neither group nor code says what a warning is about', () => {
    expect(hazardsOf({ groups: [] })).toEqual([]);
    expect(hazardsOf({ eventCode: '777', groups: [] })).toEqual([]);
  });

  it.each([
    ['a known group', { groups: ['WIND'] }, false],
    ['no group and a known code', { eventCode: '52', groups: [] }, false],
    ['an unknown group beside a known one', { groups: ['WIND', 'VOLCANIC_ASH'] }, true],
    ['no group and an unknown code', { eventCode: '777', groups: [] }, true],
    ['neither group nor code', { groups: [] }, true],
  ])('of a warning with %s are unclear: %s', (_what, codes, isUnclear) => {
    expect(isHazardUnclear(codes)).toBe(isUnclear);
  });
});

describe('a test of DWD', () => {
  it.each([
    [{ eventCode: '98', groups: [] }, true],
    [{ eventCode: '99', groups: ['WIND'] }, true],
    [{ eventCode: '52', groups: ['TEST'] }, true],
    [{ eventCode: '52', groups: ['WIND', 'TEST'] }, true],
    [{ eventCode: '52', groups: ['WIND'] }, false],
    [{ eventCode: '998', groups: [] }, false],
    [{ groups: ['TESTING'] }, false],
    [{ groups: [] }, false],
  ])('is told by code 98 or 99 or the group TEST: %o is %s', (codes, isTest) => {
    expect(isTestEvent(codes)).toBe(isTest);
  });
});

describe('a warning whose other languages carry a standard text', () => {
  const codes = ['11', '12', '13', '14', '15', '16', '57', '58', '246', '247', '248'];
  it.each(codes)('is one with code %s', (eventCode) => {
    expect(isWrittenInGermanOnly({ ...KNOWN, eventCode })).toBe(true);
  });

  it('is a watch of any code', () => {
    expect(isWrittenInGermanOnly({ ...KNOWN, urgency: 'Future' })).toBe(true);
    expect(isWrittenInGermanOnly({ groups: ['WIND'], urgency: 'Future' })).toBe(true);
  });

  it('is no other warning', () => {
    const others = WARNING_EVENTS.map(({ code }) => code).filter((code) => !codes.includes(code));
    expect(others).toEqual(expect.arrayContaining(['22', '31', '51', '59', '63', '70', '96']));
    const isOne = (eventCode: string) => isWrittenInGermanOnly({ ...KNOWN, eventCode });
    expect(others.filter(isOne)).toEqual([]);
  });
});

describe('codes that DWD’s profile does not have', () => {
  it('are none in a warning of today', () => {
    expect(unknownCodesOf(KNOWN)).toEqual([]);
    expect(unknownCodesOf({ ...KNOWN, messageType: 'Update' })).toEqual([]);
    // In the profile, but no hazard of this server.
    expect(unknownCodesOf({ ...KNOWN, eventCode: '79', groups: ['POWERLINEVIBRATION'] })).toEqual(
      [],
    );
  });

  it('are told each by its name in the file', () => {
    expect(
      unknownCodesOf({
        eventCode: '777',
        groups: ['WIND', 'VOLCANIC_ASH', 'METEOR'],
        messageType: 'Ack',
        severity: 'Unknown',
        status: 'Preliminary',
        urgency: 'Expected',
      }),
    ).toEqual([
      { name: 'status', value: 'Preliminary' },
      { name: 'msgType', value: 'Ack' },
      { name: 'urgency', value: 'Expected' },
      { name: 'severity', value: 'Unknown' },
      { name: 'II', value: '777' },
      { name: 'GROUP', value: 'VOLCANIC_ASH' },
      { name: 'GROUP', value: 'METEOR' },
    ]);
  });
});

describe('the table of events', () => {
  const byCode = new Map(WARNING_EVENTS.map((event) => [event.code, event]));

  it('has each code once, and no code of a test', () => {
    expect(byCode.size).toBe(WARNING_EVENTS.length);
    expect(byCode.has('98') || byCode.has('99')).toBe(false);
  });

  // As in the German and English files of 22 to 24 December 2026.
  it.each([
    ['11', 'near gale', 'BÖEN', 1, ['wind']],
    ['22', 'frost', 'FROST', 1, ['frost']],
    ['51', 'wind gusts', 'WINDBÖEN', 1, ['wind']],
    ['52', 'gale-force gusts', 'STURMBÖEN', 2, ['wind']],
    ['53', 'storm-force gusts', 'SCHWERE STURMBÖEN', 2, ['wind']],
    ['57', 'strong wind', 'STARKWIND', 1, ['wind']],
    ['59', 'fog', 'NEBEL', 1, ['fog']],
    ['63', 'persistent rain', 'DAUERREGEN', 2, ['rain']],
    ['64', 'heavy persistent rain', 'ERGIEBIGER DAUERREGEN', 3, ['rain']],
    ['70', 'light snowfall', 'LEICHTER SCHNEEFALL', 1, ['snow']],
    ['71', 'snowfall', 'SCHNEEFALL', 2, ['snow']],
    ['74', 'snow drifts', 'SCHNEEVERWEHUNG', 2, ['snow', 'wind']],
    ['84', 'icy surfaces', 'GLÄTTE', 1, ['ice']],
  ])('gives code %s the names %j and %j and level %i', (code, english, german, level, hazards) => {
    expect(byCode.get(code)).toMatchObject({ english, german, hazards, level });
  });
});
