import { shopifyTypeForItem } from './shopifyProductType';

describe('shopifyTypeForItem', () => {
  it.each([
    ['Sleeve Kings Euro Card Sleeves - 59mmx92mm', 'Sleeve', 'Sleeve Kings'],
    ['Mayday - Mini Euro Card Sleeve - 45mm x 68mm', 'Sleeve', 'Mayday'],
    ['Dragon Shield Matte Dual Sleeve Snow', 'Sleeve', 'Dragon Shield'],
    ['Wyrmspan Compatible Sleeves - 57mmx57mm', 'Sleeve', undefined],
    ['Zar Kesesi - 10x13 cm - Yeşil', 'Zar Kesesi', undefined],
    ['Opaque Jumbo Poly Dice (red)', 'Zar', undefined],
    ['FRP Zar Seti', 'Zar', undefined],
    ['Origins Ahri Playmat', 'Oyun Matı', undefined],
    ['Acrylic Dice Tower', 'Oyun Aksesuarı', undefined],
    ['Wingspan Speckled Eggs', 'Oyun Aksesuarı', undefined],
  ])('types the accessory %s', (name, productType, vendor) => {
    expect(shopifyTypeForItem(name, 'Aksesuarlar')).toEqual({
      productType,
      ...(vendor && { vendor }),
    });
  });

  it('types games and other categories', () => {
    expect(shopifyTypeForItem('Catan', 'Yerli Oyunlar')).toEqual({
      productType: 'Kutu Oyunu',
    });
    expect(shopifyTypeForItem('Trio', 'İthal Oyunlar')).toEqual({
      productType: 'Kutu Oyunu',
    });
    expect(shopifyTypeForItem('Riftbound Booster', 'TCG')).toEqual({
      productType: 'TCG',
    });
    expect(shopifyTypeForItem('X', undefined)).toEqual({
      productType: 'Kutu Oyunu',
    });
  });
});
