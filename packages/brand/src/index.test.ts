import { describe, expect, it } from 'vitest';
import { brand, faviconSvg } from './index';

describe('brand', () => {
  it('keeps provider names out of the product name', () => {
    expect(brand.name).not.toMatch(/lightsail|aws/i);
    expect(brand.envPrefix).toBe('KEELSON_');
  });

  it('renders a favicon svg', () => {
    expect(faviconSvg()).toContain('<svg');
  });
});
