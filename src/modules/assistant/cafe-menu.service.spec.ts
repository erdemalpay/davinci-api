import { CafeMenuService } from './cafe-menu.service';

jest.mock('../menu/menu.service', () => ({
  MenuService: class MenuService {},
}));

const category = (o: object) => ({
  _id: 8,
  name: 'Tatlılar',
  locations: [2],
  isOnlineOrder: false,
  ...o,
});
const item = (o: object) => ({
  name: 'Cheesecake',
  category: 8,
  price: 240,
  shownInMenu: true,
  locations: [2],
  description: '',
  ...o,
});

describe('CafeMenuService.getMenu', () => {
  const getMenu = (items: object[], categories = [category({})]) => {
    const menuService = {
      syncCampaignItemsForToday: jest.fn().mockResolvedValue(undefined),
      findAllUndeletedItems: jest.fn().mockResolvedValue(items),
      findActiveCategories: jest.fn().mockResolvedValue(categories),
    };
    const popupService = {
      findActive: jest
        .fn()
        .mockResolvedValue([
          { title: 'Cookie + çay 200 TL', content: 'Hafta içi özel', _id: 1 },
        ]),
    };
    return new CafeMenuService(
      menuService as never,
      popupService as never,
    ).getMenu(2);
  };

  it('lists only what the customer menu shows at that location', async () => {
    const { menu } = await getMenu([
      item({}),
      item({ name: 'Başka şube', locations: [1] }),
      item({ name: 'Gizli', shownInMenu: false }),
      item({ name: 'Fiyatsız', price: 0 }),
      item({ name: 'Ek kategoriden', category: 99, additionalCategories: [8] }),
    ]);
    expect(menu).toEqual([
      {
        category: 'Tatlılar',
        items: [
          { name: 'Cheesecake', price: 240 },
          { name: 'Ek kategoriden', price: 240 },
        ],
      },
    ]);
  });

  it('leaves out games for sale, other branches and empty categories', async () => {
    const { menu } = await getMenu(
      [item({ category: 25 }), item({ category: 5 })],
      [
        category({ _id: 25, isOnlineOrder: true }),
        category({ _id: 5, locations: [1] }),
        category({}),
      ],
    );
    expect(menu).toEqual([]);
  });

  it('keeps real descriptions and drops placeholders like "-"', async () => {
    const { menu } = await getMenu([
      item({ description: 'Labne\nYumurta' }),
      item({ description: '- 222' }),
    ]);
    expect(menu[0].items.map((i) => i.description)).toEqual([
      'Labne Yumurta',
      undefined,
    ]);
  });

  it("returns today's campaigns", async () => {
    expect((await getMenu([])).campaigns).toEqual([
      { title: 'Cookie + çay 200 TL', content: 'Hafta içi özel' },
    ]);
  });
});
