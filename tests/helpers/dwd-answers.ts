/**
 * @fileoverview Answers as DWD's servers send them. Texts with CRLF line ends are built here rather than stored as
 * files, because git would change them. Wording and layout are taken from real answers of December 2026.
 * @module tests/helpers/dwd-answers
 */

/** Lines with the CRLF that DWD's map servers put after each one, the last included. */
export const crlf = (...lines: readonly string[]): string =>
  lines.map((line) => `${line}\r\n`).join('');

/** A CSV answer of a map server. Pass the header line and the rows as served. */
export const csvAnswer = (...lines: readonly string[]): Response =>
  new Response(crlf(...lines), { headers: { 'Content-Type': 'text/csv;charset=UTF-8' } });

export interface FeatureInput {
  readonly geometry?: unknown;
  readonly properties: Readonly<Record<string, unknown>>;
}

/** A GeoJSON answer of a map server. */
export const featuresAnswer = (...features: readonly FeatureInput[]): Response =>
  Response.json({
    features: features.map(({ geometry = null, properties }, index) => ({
      geometry,
      id: `fid_${String(index).padStart(4, '0')}`,
      properties,
      type: 'Feature',
    })),
    type: 'FeatureCollection',
  });

/** How the feature service of a map server says no. It comes with status 400. */
export function wfsRefusal({
  code = 'InvalidParameterValue',
  status = 400,
  text = 'Illegal property name: NOPE for feature type CDC:OBS_DEU_P1D_T2M_X',
}: {
  readonly code?: string;
  readonly status?: number;
  readonly text?: string;
} = {}): Response {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><ows:ExceptionReport xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:ows="http://www.opengis.net/ows/1.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="2.0.0" xsi:schemaLocation="http://www.opengis.net/ows/1.1 https://cdc.dwd.de/geoserver/schemas/ows/1.1.0/owsAll.xsd">
  <ows:Exception exceptionCode="${code}" locator="GetFeature">
    <ows:ExceptionText>${text}</ows:ExceptionText>
  </ows:Exception>
</ows:ExceptionReport>
`;
  return new Response(xml, { headers: { 'Content-Type': 'application/xml' }, status });
}

/** How the picture service of a map server says no. It comes with status 200, and not always with a code. */
export function wmsRefusal({
  code,
  status = 200,
  text,
}: {
  readonly code?: string;
  readonly status?: number;
  readonly text: string;
}): Response {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><ServiceExceptionReport version="1.3.0" xmlns="http://www.opengis.net/ogc" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.opengis.net/ogc https://maps.dwd.de/geoserver/schemas/wms/1.3.0/exceptions_1_3_0.xsd">   <ServiceException${code ? ` code="${code}" locator="time"` : ''}>
      ${text}
</ServiceException></ServiceExceptionReport>`;
  return new Response(xml, { headers: { 'Content-Type': 'text/xml' }, status });
}

/** The radar's refusal of a time it does not have. */
export const timeRefusal = (): Response =>
  wmsRefusal({
    code: 'InvalidDimensionValue',
    text: 'Could not find a match for &apos;time&apos; value: &apos;2026-12-10T12:00:00Z/2026-12-10T12:30:00Z&apos;',
  });

/** What the radar says for some seconds while DWD puts new files under the layer. */
export const dataMissingRefusal = (status = 200): Response =>
  wmsRefusal({
    status,
    text: `Failed to run GetFeatureInfo on layer dwd:Radar_rv_product_1x1km_ger
Could not read coverage data.
No radar data available for product MIXED:DWD.RV_TOP_VIEW:DWD.RV_TOP_VIEW_FORECAST at Thu Dec 24 08:10:00 GMT 2026`,
  });

/** The page of DWD's gateway. Pass status 200 for the case that only the body tells. */
export function htmlPage(
  status: number,
  title = '504 Gateway Time-out',
  headers: Readonly<Record<string, string>> = {},
): Response {
  const page = `<html><body><h1>\n${title}</h1>\nThe server didn't respond in time.\n</body></html>\n`;
  return new Response(page, { headers: { 'Content-Type': 'text/html', ...headers }, status });
}

/** A folder of `opendata.dwd.de`. `path` and the names of folders end in `/`. */
export function directoryListing(path: string, names: readonly string[]): string {
  const rows = names.map(
    (name) => `<a href="${encodeURI(name)}">${name}</a>    24-Dec-2026 04:43:03    7397`,
  );
  return crlf(
    '<html>',
    `<head><title>Index of ${path}</title></head>`,
    '<body>',
    `<h1>Index of ${path}</h1><hr><pre><a href="../">../</a>`,
    ...rows,
    '</pre><hr></body>',
    '</html>',
  );
}

export const redirectTo = (location: string): Response =>
  new Response(null, { headers: { Location: location }, status: 301 });
