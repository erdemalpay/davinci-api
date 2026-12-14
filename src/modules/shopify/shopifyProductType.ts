// The Shopify product type (and, for sleeves, the vendor) a panel item gets
// when its Shopify product is created. The accessories page filters by
// product type ("Tür") and vendor ("Marka").

export const ACCESSORY_TYPES = {
  SLEEVE: 'Sleeve',
  DICE: 'Zar',
  DICE_BAG: 'Zar Kesesi',
  PLAYMAT: 'Oyun Matı',
  OTHER: 'Oyun Aksesuarı',
} as const;

export const BOARD_GAME_TYPE = 'Kutu Oyunu';

const normalize = (text?: string) =>
  (text ?? '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();

const GAME_CATEGORIES = ['yerli oyunlar', 'ithal oyunlar'];
const ACCESSORY_CATEGORIES = ['aksesuarlar', 'aksesuar'];

// An accessory's type from its name.
export function accessoryType(name?: string): string {
  const n = normalize(name);
  if (n.includes('zar kesesi') || n.includes('dice bag')) {
    return ACCESSORY_TYPES.DICE_BAG;
  }
  if (n.includes('sleeve')) return ACCESSORY_TYPES.SLEEVE;
  if (n.includes('playmat') || n.includes('oyun matı')) {
    return ACCESSORY_TYPES.PLAYMAT;
  }
  if (n.includes('dice tower') || n.includes('zar kulesi')) {
    return ACCESSORY_TYPES.OTHER;
  }
  if (/\b(dice|zar)\b/.test(n)) return ACCESSORY_TYPES.DICE;
  return ACCESSORY_TYPES.OTHER;
}

// A sleeve's brand from its name, if it names one we sell.
export function sleeveVendor(name?: string): string | undefined {
  const n = normalize(name);
  if (n.startsWith('sleeve kings')) return 'Sleeve Kings';
  if (n.startsWith('mayday')) return 'Mayday';
  if (n.startsWith('dragon shield')) return 'Dragon Shield';
  if (n.includes('spiritforged') || n.startsWith('origins')) {
    return 'Riftbound';
  }
  return undefined;
}

// Product type (and vendor for a sleeve) from the item's panel category:
// games are "Kutu Oyunu", accessories get their kind, other categories
// their own name.
export function shopifyTypeForItem(
  itemName: string | undefined,
  categoryName: string | undefined,
): { productType: string; vendor?: string } {
  const category = normalize(categoryName);
  if (ACCESSORY_CATEGORIES.includes(category)) {
    const productType = accessoryType(itemName);
    const vendor =
      productType === ACCESSORY_TYPES.SLEEVE
        ? sleeveVendor(itemName)
        : undefined;
    return { productType, ...(vendor && { vendor }) };
  }
  if (GAME_CATEGORIES.includes(category)) {
    return { productType: BOARD_GAME_TYPE };
  }
  return { productType: (categoryName ?? '').trim() || BOARD_GAME_TYPE };
}
