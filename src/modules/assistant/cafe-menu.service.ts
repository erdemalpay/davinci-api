import { Injectable } from '@nestjs/common';
import { CustomerPopupService } from '../customer-popup/customer-popup.service';
import { MenuCategory } from '../menu/category.schema';
import { MenuItem } from '../menu/item.schema';
import { MenuService } from '../menu/menu.service';

export interface CafeMenu {
  campaigns: { title: string; content: string }[];
  menu: {
    category: string;
    items: { name: string; price: number; description?: string }[];
  }[];
}

const MAX_DESCRIPTION_CHARS = 120;

// Panelde açıklaması olmayan ürünlere "-" gibi değerler yazılıyor; onlar atlanır.
const cleanDescription = (text?: string): string | undefined => {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  return /\p{L}{3}/u.test(cleaned)
    ? cleaned.slice(0, MAX_DESCRIPTION_CHARS)
    : undefined;
};

@Injectable()
export class CafeMenuService {
  constructor(
    private readonly menuService: MenuService,
    private readonly customerPopupService: CustomerPopupService,
  ) {}

  // Müşteri menüsüyle (davinci-menu) aynı ürünler, satılık oyun ve aksesuarlar hariç.
  async getMenu(location: number): Promise<CafeMenu> {
    await this.menuService.syncCampaignItemsForToday();
    const [items, categories, popups]: [
      MenuItem[],
      MenuCategory[],
      { title: string; content: string }[],
    ] = await Promise.all([
      this.menuService.findAllUndeletedItems(),
      this.menuService.findActiveCategories(),
      this.customerPopupService.findActive(location),
    ]);
    const shown = items.filter(
      (i) => i.price && i.shownInMenu && i.locations.includes(location),
    );

    return {
      campaigns: popups.map(({ title, content }) => ({ title, content })),
      menu: categories
        .filter((c) => c.locations.includes(location) && !c.isOnlineOrder)
        .map((c) => ({
          category: c.name,
          items: shown
            .filter(
              (i) =>
                i.category === c._id || i.additionalCategories?.includes(c._id),
            )
            .map((i) => ({
              name: i.name,
              price: i.price,
              description: cleanDescription(i.description),
            })),
        }))
        .filter((c) => c.items.length),
    };
  }
}
