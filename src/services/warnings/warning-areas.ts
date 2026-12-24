/**
 * @fileoverview The areas of a warning by names that find them again. DWD divides large cities into quarters, Berlin
 * into 97, so a city is named as one, unless the warning is about parts of a single city.
 * @module services/warnings/warning-areas
 */

import { nameToSend } from '@/services/places/match-place.js';
import { getPlaceIndex, type Place } from '@/services/places/place-index.js';
import type { CapArea } from './cap-parser.js';

export interface NamedAreas {
  /** Credit lines for the quarters that are named. */
  readonly credits: readonly string[];
  /** Largest population first, then by name. Every area is in one of them. */
  readonly names: readonly string[];
}

interface NamedArea {
  readonly credit?: string;
  readonly name: string;
  readonly population: number;
}

export async function nameAreas(areas: readonly CapArea[]): Promise<NamedAreas> {
  const index = await getPlaceIndex();
  const townOf = ({ cellId }: CapArea): Place | undefined => {
    const place = index.placesByCell.get(cellId);
    return place?.city ?? place;
  };
  // An area this server does not know stands alone, under the name DWD gives it.
  const byTown = Map.groupBy(areas, (area) => townOf(area) ?? area);
  const named = [...byTown].flatMap(([town, parts]): NamedArea[] => {
    if ('cellId' in town) return [{ name: town.name, population: 0 }];
    const { cells, population } = town;
    const name = nameToSend(index, town);
    if (parts.length === cells.length) return [{ name, population }];
    if (byTown.size > 1) {
      return [{ name: `${name} (${parts.length} of ${cells.length} areas)`, population }];
    }
    return parts.map((part): NamedArea => {
      const quarter = index.placesByCell.get(part.cellId);
      const credit = index.cells.get(part.cellId)?.credit;
      return {
        name: quarter ? nameToSend(index, quarter) : part.name,
        population,
        ...(credit !== undefined && { credit }),
      };
    });
  });
  named.sort(
    (one, other) => other.population - one.population || one.name.localeCompare(other.name, 'de'),
  );
  return {
    credits: [...new Set(named.flatMap(({ credit }) => credit ?? []))],
    names: named.map(({ name }) => name),
  };
}
