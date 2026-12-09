import { planOrderSync } from './shopify.order-sync-plan';

const shopifyLine = (
  over: Partial<Parameters<typeof planOrderSync>[0][0]>,
) => ({
  lineItemId: '1',
  currentQuantity: 1,
  isRestocked: false,
  ...over,
});

const panelRow = (over: Partial<Parameters<typeof planOrderSync>[1][0]>) => ({
  shopifyOrderLineItemId: '1',
  quantity: 1,
  status: 'autoserved',
  ...over,
});

describe('planOrderSync', () => {
  it('#7936: Shopifyda cikarilmis eski satirlar iptal edilir, stok eklenmez; yeni satirlar zaten var', () => {
    const plan = planOrderSync(
      [
        shopifyLine({ lineItemId: 'old1', currentQuantity: 0 }),
        shopifyLine({ lineItemId: 'old2', currentQuantity: 0 }),
        shopifyLine({ lineItemId: 'new1' }),
        shopifyLine({ lineItemId: 'new2' }),
      ],
      [
        panelRow({ shopifyOrderLineItemId: 'old1' }),
        panelRow({ shopifyOrderLineItemId: 'old2' }),
        panelRow({ shopifyOrderLineItemId: 'new1' }),
        panelRow({ shopifyOrderLineItemId: 'new2' }),
      ],
    );

    expect(plan).toEqual({
      cancels: [
        { lineItemId: 'old1', quantity: 1, restock: false },
        { lineItemId: 'old2', quantity: 1, restock: false },
      ],
      additions: [],
    });
  });

  it('stoka geri eklenerek cikarilan satir restock true ile iptal edilir', () => {
    const plan = planOrderSync(
      [shopifyLine({ currentQuantity: 0, isRestocked: true })],
      [panelRow({})],
    );

    expect(plan.cancels).toEqual([
      { lineItemId: '1', quantity: 1, restock: true },
    ]);
  });

  it('adedi azaltilan satirin sadece farki iptal edilir', () => {
    const plan = planOrderSync(
      [shopifyLine({ currentQuantity: 1 })],
      [panelRow({ quantity: 3 })],
    );

    expect(plan.cancels).toEqual([
      { lineItemId: '1', quantity: 2, restock: false },
    ]);
  });

  it('Shopifyda olup panelde hic olmayan satir eklenir', () => {
    const plan = planOrderSync(
      [shopifyLine({ lineItemId: '2', currentQuantity: 2 })],
      [],
    );

    expect(plan).toEqual({
      cancels: [],
      additions: [{ lineItemId: '2', quantity: 2 }],
    });
  });

  it('panelde iptal edilmis satir yeniden eklenmez, tekrar iptal edilmez', () => {
    const plan = planOrderSync(
      [shopifyLine({ currentQuantity: 1 })],
      [panelRow({ status: 'cancelled' })],
    );

    expect(plan).toEqual({ cancels: [], additions: [] });
  });

  it('Shopify ile ayni olan sipariste hicbir aksiyon yok (ikinci calistirma)', () => {
    const plan = planOrderSync(
      [shopifyLine({ currentQuantity: 0 }), shopifyLine({ lineItemId: '2' })],
      [
        panelRow({ status: 'cancelled' }),
        panelRow({ shopifyOrderLineItemId: '2' }),
      ],
    );

    expect(plan).toEqual({ cancels: [], additions: [] });
  });
});
