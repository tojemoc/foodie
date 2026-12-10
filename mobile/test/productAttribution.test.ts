import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { productAttribution } from '../src/products/lookup.ts';

describe('productAttribution', () => {
  it('names the license for Open Food Facts lookups, including cache hits', () => {
    assert.match(productAttribution('openfoodfacts') ?? '', /Open Database License.*CC BY-SA/);
    assert.match(productAttribution('openfoodfacts+cache') ?? '', /Open Database License.*CC BY-SA/);
    assert.match(productAttribution('openfoodfacts+cache+cache') ?? '', /Open Database License.*CC BY-SA/);
  });

  it('omits attribution for local/manual sources', () => {
    assert.equal(productAttribution('produce:color'), null);
    assert.equal(productAttribution('manual'), null);
  });
});
