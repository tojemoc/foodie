import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeCachedProduct, productAttribution } from '../src/products/lookup.ts';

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


describe('mergeCachedProduct', () => {
  const existing = {
    name: 'Milk',
    imageUrl: 'https://images.openfoodfacts.org/milk.jpg',
    source: 'openfoodfacts',
  };

  it('keeps a provider image only when the provider source is retained', () => {
    const merged = mergeCachedProduct(existing, {
      name: 'Milk updated',
      source: 'openfoodfacts+cache',
    });
    assert.equal(merged.imageUrl, existing.imageUrl);
    assert.match(productAttribution(merged.source) ?? '', /Open Database License/);
  });

  it('drops a provider image when the entry becomes manual', () => {
    const merged = mergeCachedProduct(existing, {
      name: 'Milk updated',
      source: 'manual',
    });
    assert.equal(merged.imageUrl, undefined);
    assert.equal(merged.source, 'manual');
  });
});
