// Custom graphite basemap built only from the OSM extract shipped in the repo (no tile service, no key).
import type { StyleSpecification } from 'maplibre-gl';

export const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL) · NH48 extract via Overpass';

export function baseStyle(night = true): StyleSpecification {
  const bg = night ? '#15171a' : '#22262a';
  return {
    version: 8,
    name: 'truckshield-graphite',
    sources: {
      ctx: { type: 'geojson', data: '/data/context.geojson', attribution: ATTRIBUTION },
    },
    sky: {
      'sky-color': '#0e1012', 'horizon-color': '#2a2f35', 'fog-color': '#15171a', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.35,
      'atmosphere-blend': 0,
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': bg } },
      { id: 'farmland', type: 'fill', source: 'ctx', filter: ['all', ['==', ['get', 'class'], 'area'], ['in', ['get', 'kind'], ['literal', ['farmland', 'orchard']]]], paint: { 'fill-color': '#1b1e1d', 'fill-outline-color': '#222624' } },
      { id: 'built', type: 'fill', source: 'ctx', filter: ['all', ['==', ['get', 'class'], 'area'], ['in', ['get', 'kind'], ['literal', ['industrial', 'residential', 'commercial']]]], paint: { 'fill-color': '#1d2023', 'fill-outline-color': '#2a2e33' } },
      { id: 'fuel', type: 'fill', source: 'ctx', filter: ['all', ['==', ['get', 'class'], 'area'], ['==', ['get', 'kind'], 'fuel']], paint: { 'fill-color': '#2b2a25', 'fill-outline-color': '#5c5440' } },
      { id: 'water', type: 'fill', source: 'ctx', filter: ['all', ['==', ['get', 'class'], 'area'], ['==', ['get', 'kind'], 'water']], paint: { 'fill-color': '#1c2830' } },
      { id: 'waterway', type: 'line', source: 'ctx', filter: ['==', ['get', 'class'], 'waterway'], paint: { 'line-color': '#243540', 'line-width': 1.2 } },
      { id: 'rail', type: 'line', source: 'ctx', filter: ['==', ['get', 'class'], 'rail'], paint: { 'line-color': '#3a3f44', 'line-width': 1.4, 'line-dasharray': [3, 2] } },
      {
        id: 'roads-minor', type: 'line', source: 'ctx',
        filter: ['all', ['==', ['get', 'class'], 'road'], ['in', ['get', 'kind'], ['literal', ['service', 'unclassified', 'tertiary']]]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#2e3236', 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 0.6, 16, 4, 19, 12] },
      },
      {
        id: 'roads-major', type: 'line', source: 'ctx',
        filter: ['all', ['==', ['get', 'class'], 'road'], ['in', ['get', 'kind'], ['literal', ['secondary', 'primary', 'primary_link', 'trunk_link']]]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#3c4247', 'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 11, 1, 16, 6, 19, 18] },
      },
      {
        // the NH48 carriageways themselves; at close zoom the 3D road mesh takes over
        id: 'nh48', type: 'line', source: 'ctx', filter: ['==', ['get', 'class'], 'nh48'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#a39d8e',
          'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 10, 1.6, 14, 3.6, 16, 9],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 15.5, 1, 16.5, 0],
        },
      },
    ],
  };
}
