'use strict';

/**
 * npm run db:import-boundaries -- --counties <file.geojson> [--name-property NAME]
 * npm run db:import-boundaries -- --sub-counties <file.geojson> --name-property NAME --county-property COUNTY
 *
 * Loads Kenya county / sub-county boundary polygons so GPS points resolve to the
 * exact county (used for Kenya-only checks and county-targeted advertisements).
 *
 * Source: "Kenya - Subnational Administrative Boundaries" (OCHA / HDX, CC BY-IGO):
 *   https://data.humdata.org/dataset/cod-ab-ken
 * Download the GeoJSON files, then run this script. Property names differ between
 * dataset versions; open the file and check (commonly ADM1_EN for counties).
 */

const fs = require('node:fs');
const db = require('../src/config/database');
const { importBoundaries } = require('../src/services/location.service');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const countiesFile = arg('--counties');
  const subCountiesFile = arg('--sub-counties');
  if (!countiesFile && !subCountiesFile) {
    throw new Error(
      'Pass --counties <file.geojson> and/or --sub-counties <file.geojson>. See the header of this script.',
    );
  }

  const jobs = [];
  if (countiesFile)
    jobs.push({ file: countiesFile, level: 'county', nameProperty: arg('--name-property') || 'ADM1_EN' });
  if (subCountiesFile) {
    jobs.push({
      file: subCountiesFile,
      level: 'sub_county',
      nameProperty: arg('--sub-name-property') || arg('--name-property') || 'ADM2_EN',
      countyProperty: arg('--county-property') || 'ADM1_EN',
    });
  }

  for (const job of jobs) {
    const geo = JSON.parse(fs.readFileSync(job.file, 'utf8'));
    if (!Array.isArray(geo.features)) throw new Error(`${job.file} is not a GeoJSON FeatureCollection`);
    const { updated, unmatched } = await importBoundaries(geo.features, job);
    console.log(`\n✔ ${job.level}: ${updated} boundaries loaded from ${job.file}`);
    if (unmatched.length) {
      console.log(`  ${unmatched.length} feature(s) did not match a name in the database:`);
      for (const n of unmatched.slice(0, 30)) console.log(`    - ${n}`);
      console.log('  Fix the names in Kenya Location Management (or the file) and re-run.');
    }
  }
}

main()
  .catch((err) => {
    console.error(`\n✘ ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => db.close());
