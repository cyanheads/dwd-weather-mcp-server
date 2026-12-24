/**
 * @fileoverview DWD's tables as text. Rows are real ones of December 2026, or real ones changed in the one point that a
 * test is about.
 * @module tests/services/dwd/delimited-text.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';
import { crlf } from '../../helpers/dwd-answers.js';

const HEADER =
  'FID,SDO_GUID,SDO_CODE,SDO_NAME,ZEITSTEMPEL,ZEITINTERVALL,WERT,EINHEIT,QUALITAET_BYTE,QUALITAET_NIVEAU';
const COSCHEN =
  'OBS_DEU_P1D_T2M_X.1.3202,812300325095,6170,Neißemünde-Coschen,2026-06-28T00:00:00,P1D,41.7,°C,3,10';
const MUSKAU =
  'OBS_DEU_P1D_T2M_X.1.3203,812300001319,3426,"Muskau, Bad",2026-06-28T00:00:00,P1D,41.5,°C,3,10';

const read = (text: string, columns: readonly string[], delimiter: ',' | ';' = ',') => [
  ...readDelimited(text, delimiter, columns),
];

/** The error of a table that cannot be read to its end. */
function failureOf(text: string, columns: readonly string[] = ['SDO_CODE']): unknown {
  try {
    read(text, columns);
  } catch (error) {
    return error;
  }
  return 'no error';
}

const changed = (message: string, data = {}) => ({
  code: JsonRpcErrorCode.SerializationError,
  data: { ...data, reason: 'upstream_changed' },
  message,
});

describe('the rows of a table', () => {
  it('hold the columns asked for, in every row', () => {
    expect(read(crlf(HEADER, COSCHEN, MUSKAU), ['SDO_CODE', 'SDO_NAME', 'WERT'])).toEqual([
      { SDO_CODE: '6170', SDO_NAME: 'Neißemünde-Coschen', WERT: '41.7' },
      { SDO_CODE: '3426', SDO_NAME: 'Muskau, Bad', WERT: '41.5' },
    ]);
  });

  it('are found by the names in the header, whatever the order', () => {
    const text = crlf('WERT,EINHEIT,SDO_CODE', '41.7,°C,6170');
    expect(read(text, ['SDO_CODE', 'WERT'])).toEqual([{ SDO_CODE: '6170', WERT: '41.7' }]);
  });

  it('take the first of two columns with one name', () => {
    const text = crlf(
      'Jahr;Jahr;Brandenburg/Berlin;Brandenburg;',
      '1881;year;     7.55;     7.54;',
    );
    expect(read(text, ['Jahr', 'Brandenburg'], ';')).toEqual([
      { Brandenburg: '7.54', Jahr: '1881' },
    ]);
  });

  it('are found by padded names, and their padding is cut off', () => {
    const text = crlf(
      'STATIONS_ID;MESS_DATUM;  QN;PP_10;TT_10;TM5_10;RF_10;TD_10;eor',
      '       1443;202612230000;    2;  990.4;   5.5;   5.4;  99.2;   5.4;eor',
    );
    expect(read(text, ['STATIONS_ID', 'QN', 'TT_10', 'eor'], ';')).toEqual([
      { eor: 'eor', QN: '2', STATIONS_ID: '1443', TT_10: '5.5' },
    ]);
  });

  it('read the same with LF as with CRLF', () => {
    const columns = ['SDO_NAME', 'QUALITAET_NIVEAU'];
    const withCrlf = read(crlf(HEADER, MUSKAU, COSCHEN), columns);
    expect(read(`${HEADER}\n${MUSKAU}\n${COSCHEN}\n`, columns)).toEqual(withCrlf);
    expect(withCrlf[1]).toEqual({ QUALITAET_NIVEAU: '10', SDO_NAME: 'Neißemünde-Coschen' });
  });

  it('keep an empty value empty, at the end of a line too', () => {
    const text = crlf('A,B,C', '1,,', ',"",3');
    expect(read(text, ['A', 'B', 'C'])).toEqual([
      { A: '1', B: '', C: '' },
      { A: '', B: '', C: '3' },
    ]);
  });

  it('keep what quotes protect: delimiters, line breaks, quotes and blanks', () => {
    const text = crlf(
      'LANG,TEXT,N',
      'deu,"<td style=""text-align:left"">08:45, täglich</td>\r\n  <br>\n",1',
      'deu,"""",2',
      '"deu"," a ","3"',
    );
    expect(read(text, ['LANG', 'TEXT', 'N'])).toEqual([
      {
        LANG: 'deu',
        N: '1',
        TEXT: '<td style="text-align:left">08:45, täglich</td>\r\n  <br>\n',
      },
      { LANG: 'deu', N: '2', TEXT: '"' },
      { LANG: 'deu', N: '3', TEXT: ' a ' },
    ]);
  });

  it('do not include blank lines', () => {
    expect(read('A;B\r\n\r\n1;2\r\n\r\n\r\n', ['A', 'B'], ';')).toEqual([{ A: '1', B: '2' }]);
  });

  it('are none when only the header came, which is an empty result and no failure', () => {
    expect(read(crlf(HEADER), ['SDO_CODE'])).toEqual([]);
  });
});

describe('a table that cannot be trusted', () => {
  it.each([
    ['a column is missing', crlf('SDO_ID,WERT', '6170,41.7')],
    ['a name is written in other letters', crlf('sdo_code,WERT', '6170,41.7')],
    ['a column is missing from a table without rows', crlf('WERT')],
  ])('is refused when %s', (_what, text) => {
    expect(failureOf(text)).toMatchObject(
      changed('the column SDO_CODE is missing.', { column: 'SDO_CODE' }),
    );
  });

  it.each([
    ['too few', '1,2', 2],
    ['too many', '1,2,3,4', 4],
  ])('is refused when a row has %s fields, and the row is named', (_what, row, fields) => {
    expect(failureOf(crlf('SDO_CODE,B,C', '1,2,3', row, '1,2,3'))).toMatchObject(
      changed(`row 2 has ${fields} fields where the header has 3.`),
    );
  });

  it.each([
    ['in the last number', `${HEADER}\r\n${COSCHEN}`.slice(0, -1)],
    ['between the last number and its line break', `${HEADER}\r\n${COSCHEN}`],
    ['between CR and LF', `${HEADER}\r\n${COSCHEN}\r`],
    ['in the header', 'FID,SDO_CO'],
    ['at the end of the header', HEADER],
    ['inside quotes', `${HEADER}\r\n${MUSKAU.slice(0, MUSKAU.indexOf('Bad'))}`],
    ['inside quotes after a line break', 'SDO_CODE,B\r\n1,"a\r\n'],
    ['after a closing quote', 'SDO_CODE,B\r\n1,"a"'],
    ['after a closing quote and CR', 'SDO_CODE,B\r\n1,"a"\r'],
    ['after a delimiter', 'SDO_CODE,B\r\n1,'],
  ])('is refused when it was cut off %s', (_where, text) => {
    expect(failureOf(text, text.startsWith('FID,SDO_CO') ? ['FID'] : ['SDO_CODE'])).toMatchObject(
      changed('the table is cut off.'),
    );
  });

  it('is refused when text follows a closing quote', () => {
    expect(failureOf(crlf('SDO_CODE,B', '1,"a"b'))).toMatchObject(
      changed('a quoted field is not closed properly.'),
    );
  });

  it.each([
    ['nothing', ''],
    ['blank lines', '\r\n\r\n'],
  ])('is refused when it is %s, without even a header', (_what, text) => {
    expect(failureOf(text)).toMatchObject(changed('the table is empty, without even a header.'));
  });
});

describe('the work to read a table', () => {
  it.each([
    ['text 1', (size: number) => crlf('SDO_CODE,B', ...Array.from({ length: size }, () => '1,2'))],
    ['text 2', (size: number) => crlf('SDO_CODE', `"${'""'.repeat(size * 4)}"`)],
    ['text 3', (size: number) => crlf('SDO_CODE', ` ${' '.repeat(size * 8)}1`)],
  ])('grows in step with its length: %s', (_what, build) => {
    const growth = cpuGrowth((text) => {
      read(text, ['SDO_CODE']);
    }, build);
    expect(growth).toBeLessThan(IN_STEP);
  });
});
