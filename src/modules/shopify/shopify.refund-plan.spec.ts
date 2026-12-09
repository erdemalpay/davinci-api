import { planRefundActions } from './shopify.refund-plan';

const line = (over: any = {}) => ({
  line_item_id: 15654065373241,
  quantity: 1,
  restock_type: 'return',
  subtotal: 1500,
  ...over,
});

describe('planRefundActions', () => {
  describe('mevcut davranis korunmali', () => {
    it('restock_type "return" gelen satiri iptal eder ve stogu geri koyar (log 7397)', () => {
      const actions = planRefundActions({
        order_id: 6574953529401,
        restock: true,
        refund_line_items: [
          line({
            line_item_id: 15584322682937,
            restock_type: 'return',
            subtotal: 2199,
          }),
        ],
        transactions: [{ kind: 'refund', status: 'success', amount: '249.00' }],
      });

      expect(actions).toEqual([
        {
          type: 'cancel',
          lineItemId: '15584322682937',
          quantity: 1,
          restock: true,
        },
      ]);
    });

    it('orders/cancelled formatindaki refunds[] dizisini de isler', () => {
      const actions = planRefundActions({
        id: 123,
        refunds: [{ refund_line_items: [line({ restock_type: 'return' })] }],
      });

      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ type: 'cancel', restock: true });
    });

    it('orders/cancelled formatinda refund ID siparis ID degil, refunds[].id olmali', () => {
      const refundShape = planRefundActions({
        id: 949114142777,
        refund_line_items: [
          line({ restock_type: 'no_restock', subtotal: 1500 }),
        ],
        transactions: [{ kind: 'refund', amount: '51.00' }],
      });

      const orderShape = planRefundActions({
        id: 6611692093497,
        refunds: [
          {
            id: 949114142777,
            refund_line_items: [
              line({ restock_type: 'no_restock', subtotal: 1500 }),
            ],
            transactions: [{ kind: 'refund', amount: '51.00' }],
          },
        ],
      });

      expect(refundShape).toEqual(orderShape);
      expect(orderShape[0]).toMatchObject({ refundId: '949114142777' });
    });

    it('her refund kendi transaction toplamiyla degerlendirilir', () => {
      const actions = planRefundActions({
        id: 1,
        refunds: [
          {
            id: 11,
            refund_line_items: [
              line({
                line_item_id: 1,
                restock_type: 'no_restock',
                subtotal: 1000,
              }),
            ],
            transactions: [{ kind: 'refund', amount: '100.00' }],
          },
          {
            id: 22,
            refund_line_items: [
              line({
                line_item_id: 2,
                restock_type: 'no_restock',
                subtotal: 1000,
              }),
            ],
            transactions: [{ kind: 'refund', amount: '250.00' }],
          },
        ],
      });

      expect(actions).toEqual([
        { type: 'refund', lineItemId: '1', refundAmount: 100, refundId: '11' },
        { type: 'refund', lineItemId: '2', refundAmount: 250, refundId: '22' },
      ]);
    });

    it('line_item_id olmayan satiri atlar', () => {
      expect(
        planRefundActions({
          refund_line_items: [line({ line_item_id: null })],
        }),
      ).toEqual([]);
    });

    it('quantity 0 olan satiri atlar', () => {
      expect(
        planRefundActions({
          refund_line_items: [line({ quantity: 0 })],
        }),
      ).toEqual([]);
    });

    it('refund_line_items bos ise hicbir aksiyon uretmez', () => {
      expect(planRefundActions({ refund_line_items: [] })).toEqual([]);
      expect(planRefundActions({})).toEqual([]);
    });
  });

  describe('no_restock -> iptal degil, kismi para iadesi', () => {
    it('#4858: 1500 TL satirdan 51 TL iade edilmis, siparis iptal edilmemeli (log 8589)', () => {
      const actions = planRefundActions({
        order_id: 6611692093497,
        restock: false,
        refund_line_items: [
          line({ restock_type: 'no_restock', subtotal: 1500 }),
        ],
        transactions: [{ kind: 'refund', status: 'pending', amount: '51.00' }],
      });

      expect(actions).toEqual([
        {
          type: 'refund',
          lineItemId: '15654065373241',
          refundAmount: 51,
        },
      ]);
    });

    it('#5195: no_restock + tam tutar iadesi iptaldir ama stok EKLENMEZ (log 8416)', () => {
      const actions = planRefundActions({
        refund_line_items: [line({ restock_type: 'no_restock', subtotal: 2 })],
        transactions: [{ kind: 'refund', status: 'pending', amount: '2.00' }],
      });

      expect(actions).toEqual([
        {
          type: 'cancel',
          lineItemId: '15654065373241',
          quantity: 1,
          restock: false,
        },
      ]);
    });

    it('#5218: tutar da para hareketi de 0 ise iptaldir, stok EKLENMEZ (log 8458)', () => {
      const actions = planRefundActions({
        refund_line_items: [line({ restock_type: 'no_restock', subtotal: 0 })],
        transactions: [],
      });

      expect(actions).toEqual([
        {
          type: 'cancel',
          lineItemId: '15654065373241',
          quantity: 1,
          restock: false,
        },
      ]);
    });

    it('#7936: para iadesi olmadan no_restock cikarilan satir iptaldir, stok EKLENMEZ (log 15749)', () => {
      const actions = planRefundActions({
        id: 1001742172217,
        refund_line_items: [
          line({
            line_item_id: 50945827274809,
            restock_type: 'no_restock',
            subtotal: 899,
          }),
          line({
            line_item_id: 50945827307577,
            restock_type: 'no_restock',
            subtotal: 629,
          }),
        ],
        transactions: [],
      });

      expect(actions).toEqual([
        {
          type: 'cancel',
          lineItemId: '50945827274809',
          quantity: 1,
          restock: false,
        },
        {
          type: 'cancel',
          lineItemId: '50945827307577',
          quantity: 1,
          restock: false,
        },
      ]);
    });

    it('iki adimli iade: satirsiz sadece para iadesi satir aksiyonu uretmez', () => {
      const actions = planRefundActions({
        id: 999,
        refund_line_items: [],
        transactions: [{ kind: 'refund', status: 'success', amount: '899.00' }],
      });

      expect(actions).toEqual([]);
    });

    it('kargo dahil iade satir tutarini asiyorsa iptal sayilir, stok eklenmez', () => {
      const actions = planRefundActions({
        refund_line_items: [
          line({ restock_type: 'no_restock', subtotal: 100 }),
        ],
        transactions: [{ kind: 'refund', status: 'success', amount: '235.00' }],
      });

      expect(actions).toEqual([
        {
          type: 'cancel',
          lineItemId: '15654065373241',
          quantity: 1,
          restock: false,
        },
      ]);
    });

    it('refund disindaki transaction turlerini toplamaz', () => {
      const actions = planRefundActions({
        refund_line_items: [
          line({ restock_type: 'no_restock', subtotal: 1500 }),
        ],
        transactions: [
          { kind: 'sale', status: 'success', amount: '9429.00' },
          { kind: 'refund', status: 'success', amount: '51.00' },
        ],
      });

      expect(actions[0]).toMatchObject({ refundAmount: 51 });
    });

    it('REFUND (buyuk harf) transaction turunu de tanir', () => {
      const actions = planRefundActions({
        refund_line_items: [
          line({ restock_type: 'no_restock', subtotal: 1500 }),
        ],
        transactions: [{ kind: 'REFUND', status: 'SUCCESS', amount: '51.00' }],
      });

      expect(actions[0]).toMatchObject({ refundAmount: 51 });
    });
  });

  describe('karisik iade (hem iade edilen hem edilmeyen satir)', () => {
    const mixedLines = [
      line({ line_item_id: 1, restock_type: 'return', subtotal: 500 }),
      line({ line_item_id: 2, restock_type: 'no_restock', subtotal: 300 }),
      line({ line_item_id: 3, restock_type: 'no_restock', subtotal: 200 }),
    ];

    it('iptal edilen satirin tutarini dustukten sonra kalani paylastirir', () => {
      const actions = planRefundActions({
        refund_line_items: mixedLines,
        transactions: [{ kind: 'refund', status: 'success', amount: '700.00' }],
      });

      expect(actions).toEqual([
        { type: 'cancel', lineItemId: '1', quantity: 1, restock: true },
        { type: 'refund', lineItemId: '2', refundAmount: 120 },
        { type: 'refund', lineItemId: '3', refundAmount: 80 },
      ]);
    });

    it('toplam dusum gercekte geri giden paraya esit olmali', () => {
      const actions = planRefundActions({
        refund_line_items: mixedLines,
        transactions: [{ kind: 'refund', status: 'success', amount: '700.00' }],
      });

      const dusum = actions.reduce((sum, action) => {
        if (action.type === 'refund') return sum + action.refundAmount;
        if (action.type !== 'cancel') return sum;
        const item = mixedLines.find(
          (line) => String(line.line_item_id) === action.lineItemId,
        );
        return sum + item.subtotal;
      }, 0);

      expect(dusum).toBe(700);
    });

    it('tum satirlar tam iade edilmisse hepsi iptaldir, stok sadece iade edilende artar', () => {
      const actions = planRefundActions({
        refund_line_items: mixedLines,
        transactions: [
          { kind: 'refund', status: 'success', amount: '1000.00' },
        ],
      });

      expect(actions).toEqual([
        { type: 'cancel', lineItemId: '1', quantity: 1, restock: true },
        { type: 'cancel', lineItemId: '2', quantity: 1, restock: false },
        { type: 'cancel', lineItemId: '3', quantity: 1, restock: false },
      ]);
    });
  });
});
