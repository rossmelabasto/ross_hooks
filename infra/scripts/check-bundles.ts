import { globSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// An ESM bundle can build fine and still fail to load, for example on a require() left inside.
process.env.TABLE_NAME = 'any';
process.env.AWS_REGION = 'us-east-1';

const bundles = globSync(`${import.meta.dirname}/../cdk.out/asset.*/index.mjs`);
if (bundles.length !== 4) throw new Error(`expected 4 bundles, found ${bundles.length}`);
for (const bundle of bundles) {
  const { handler } = await import(pathToFileURL(bundle).href);
  if (typeof handler !== 'function') throw new Error(`${bundle} does not export a handler`);
}
console.info('4 bundles load and export a handler');
