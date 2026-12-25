import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AddFairItemsDto, CreateFairDto } from './fair.dto';
import { FairStatus } from './fair.schema';
import { FairService } from './fair.service';

jest.mock('../websocket/websocket.gateway', () => ({
  AppWebSocketGateway: class AppWebSocketGateway {},
}));
jest.mock('../accounting/accounting.service', () => ({
  AccountingService: class AccountingService {},
}));
jest.mock('../order/order.service', () => ({
  OrderService: class OrderService {},
}));
jest.mock('../menu/menu.service', () => ({
  MenuService: class MenuService {},
}));

const user = { _id: 'hilmi' } as never;
const DEPOT = 6;
const FAIR_LOCATION = 17;

// main.ts'teki ValidationPipe gibi: "12" sayıya çevrilir
const errorsFor = (Dto: new () => object, body: object) =>
  validate(plainToInstance(Dto, body, { enableImplicitConversion: true }));

describe('CreateFairDto', () => {
  it('boş ya da sadece boşluktan oluşan adı reddeder', async () => {
    expect(await errorsFor(CreateFairDto, { name: 'CerModern' })).toHaveLength(
      0,
    );
    for (const name of ['', '   ']) {
      expect(await errorsFor(CreateFairDto, { name })).toHaveLength(1);
    }
  });
});

describe('AddFairItemsDto', () => {
  const row = { item: 5, price: 2229, quantity: 12 };

  it('birden çok ürünü kabul eder', async () => {
    const items = [row, { ...row, item: 6 }];
    expect(await errorsFor(AddFairItemsDto, { items })).toHaveLength(0);
  });

  it('boş listeyi, aynı ürünü iki kez, sıfır/eksi/küsuratlı adedi ve eksi fiyatı reddeder', async () => {
    for (const items of [
      [],
      [row, row],
      [{ ...row, quantity: 0 }],
      [{ ...row, quantity: -1 }],
      [{ ...row, quantity: 1.5 }],
      [{ ...row, price: -1 }],
    ]) {
      expect(await errorsFor(AddFairItemsDto, { items })).toHaveLength(1);
    }
  });
});

describe('FairService', () => {
  const magicalAthlete = {
    name: 'Magical Athlete',
    itemProduction: [
      { product: 'magical_athlete', quantity: 1, isDecrementStock: true },
      { product: 'bag', quantity: 1, isDecrementStock: false },
    ],
  };
  const bundle = {
    name: 'Paket',
    itemProduction: [
      { product: 'magical_athlete', quantity: 1, isDecrementStock: true },
      { product: 'flip_7', quantity: 2, isDecrementStock: true },
    ],
  };
  const menuItems: Record<number, object> = {
    5: magicalAthlete,
    6: bundle,
    7: { name: 'Çay', itemProduction: [] },
  };

  const setup = ({
    status = FairStatus.ONGOING,
    items = [] as object[],
    stocks = [
      { product: 'magical_athlete', location: DEPOT, quantity: 50 },
      { product: 'flip_7', location: DEPOT, quantity: 50 },
    ],
    exists = true,
    hasOrder = false,
    hasUnpaidOrder = false,
  } = {}) => {
    const fair = {
      _id: 1,
      location: FAIR_LOCATION,
      status,
      items,
      markModified: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
      populate: jest
        .fn()
        .mockResolvedValue({ location: { name: 'CerModern' } }),
    };
    const fairModel = {
      create: jest.fn().mockResolvedValue(fair),
      findById: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(exists ? fair : null),
      }),
    };
    const locationService = {
      isNameInUse: jest.fn().mockResolvedValue(null),
      updateLocation: jest.fn(),
      archiveFairLocation: jest.fn(),
      createFairLocation: jest.fn().mockResolvedValue({ _id: FAIR_LOCATION }),
    };
    const menuService = {
      findItemById: jest.fn(async (id: number) => menuItems[id] ?? null),
    };
    const accountingService = {
      findAllStocks: jest.fn().mockResolvedValue(stocks),
      stockTransfer: jest.fn(),
    };
    const orderService = {
      hasOrderAtLocation: jest.fn().mockResolvedValue(hasOrder),
      hasUnpaidOrderAtLocation: jest.fn().mockResolvedValue(hasUnpaidOrder),
    };
    const websocketGateway = { emitFairChanged: jest.fn() };
    const service = new FairService(
      fairModel as never,
      locationService as never,
      menuService as never,
      accountingService as never,
      orderService as never,
      websocketGateway as never,
    );
    return {
      service,
      fair,
      fairModel,
      locationService,
      accountingService,
      websocketGateway,
    };
  };

  it('fuar açılınca aynı isimle lokasyon da açılır', async () => {
    const { service, fairModel, locationService, websocketGateway } = setup();
    // Panel yeni satırı bu cevapla gösterir, ad lokasyondan gelir
    await expect(service.create({ name: 'CerModern' })).resolves.toEqual({
      location: { name: 'CerModern' },
    });
    expect(locationService.createFairLocation).toHaveBeenCalledWith(
      'CerModern',
    );
    expect(fairModel.create).toHaveBeenCalledWith({ location: FAIR_LOCATION });
    expect(websocketGateway.emitFairChanged).toHaveBeenCalledTimes(1);
  });

  it('aynı isimde lokasyon varsa fuar açmaz', async () => {
    const { service, fairModel, locationService } = setup();
    locationService.isNameInUse.mockResolvedValue({ _id: 2 });
    await expect(service.create({ name: 'Neorama' })).rejects.toThrow(
      BadRequestException,
    );
    expect(locationService.createFairLocation).not.toHaveBeenCalled();
    expect(fairModel.create).not.toHaveBeenCalled();
  });

  it('ürünleri depodan fuara taşır, stok düşmeyen parçaya dokunmaz', async () => {
    const { service, fair, accountingService } = setup();
    await service.addItems(user, 1, {
      items: [
        { item: 5, price: 2229, quantity: 12 },
        { item: 6, price: 3000, quantity: 3 },
      ],
    });
    expect(accountingService.stockTransfer.mock.calls).toEqual([
      [user, DEPOT, FAIR_LOCATION, 'magical_athlete', 12],
      [user, DEPOT, FAIR_LOCATION, 'magical_athlete', 3],
      [user, DEPOT, FAIR_LOCATION, 'flip_7', 6],
    ]);
    expect(fair.items).toEqual([
      { item: 5, price: 2229, quantity: 12 },
      { item: 6, price: 3000, quantity: 3 },
    ]);
  });

  it('sonradan eklenen adet üstüne eklenir, fiyat son girilen olur', async () => {
    const { service, fair } = setup({
      items: [{ item: 5, price: 2229, quantity: 12 }],
    });
    await service.addItems(user, 1, {
      items: [{ item: 5, price: 2100, quantity: 4 }],
    });
    expect(fair.items).toEqual([{ item: 5, price: 2100, quantity: 16 }]);
  });

  it('yarıda hata olursa taşınan ürünler kaydedilir ve panele haber verilir', async () => {
    const { service, fair, accountingService, websocketGateway } = setup();
    accountingService.stockTransfer
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('bağlantı koptu'));
    await expect(
      service.addItems(user, 1, {
        items: [
          { item: 5, price: 2229, quantity: 12 },
          { item: 6, price: 3000, quantity: 3 },
        ],
      }),
    ).rejects.toThrow('bağlantı koptu');
    expect(fair.items).toEqual([{ item: 5, price: 2229, quantity: 12 }]);
    expect(websocketGateway.emitFairChanged).toHaveBeenCalledTimes(1);
  });

  it('depoda bir ürün bile yetmiyorsa hiçbir şey taşımaz ve adını söyler', async () => {
    const { service, fair, accountingService } = setup();
    // 45 + 10 = 55 magical_athlete, depoda 50 var
    await expect(
      service.addItems(user, 1, {
        items: [
          { item: 5, price: 2229, quantity: 45 },
          { item: 6, price: 3000, quantity: 10 },
        ],
      }),
    ).rejects.toThrow("Neorama Depo'da yeterli stok yok: Paket");
    expect(accountingService.stockTransfer).not.toHaveBeenCalled();
    expect(fair.items).toEqual([]);
  });

  it('stok takibi olmayan ya da silinmiş ürünü reddeder', async () => {
    const { service, accountingService } = setup();
    const add = (item: number) =>
      service.addItems(user, 1, { items: [{ item, price: 1, quantity: 1 }] });
    await expect(add(7)).rejects.toThrow('Çay için stok takibi yok');
    await expect(add(99)).rejects.toThrow(NotFoundException);
    expect(accountingService.stockTransfer).not.toHaveBeenCalled();
  });

  it('fuar bitince fuarda kalan stok depoya döner, lokasyonu arşivlenir', async () => {
    const { service, fair, accountingService, locationService } = setup({
      stocks: [
        { product: 'magical_athlete', location: FAIR_LOCATION, quantity: 9 },
        { product: 'flip_7', location: FAIR_LOCATION, quantity: 0 },
        { product: 'magical_athlete', location: DEPOT, quantity: 38 },
      ],
    });
    await service.finish(user, 1);
    expect(accountingService.stockTransfer.mock.calls).toEqual([
      [user, FAIR_LOCATION, DEPOT, 'magical_athlete', 9],
    ]);
    expect(locationService.archiveFairLocation).toHaveBeenCalledWith(
      FAIR_LOCATION,
    );
    expect(fair.status).toBe(FairStatus.FINISHED);
    expect(fair.save).toHaveBeenCalled();
  });

  it('ödemesi alınmamış satış varken fuarı bitirmez', async () => {
    const { service, fair, accountingService, locationService } = setup({
      hasUnpaidOrder: true,
      stocks: [
        { product: 'magical_athlete', location: FAIR_LOCATION, quantity: 9 },
      ],
    });
    await expect(service.finish(user, 1)).rejects.toThrow(
      'Ödemesi alınmamış satış varken fuar bitirilemez',
    );
    expect(accountingService.stockTransfer).not.toHaveBeenCalled();
    expect(locationService.archiveFairLocation).not.toHaveBeenCalled();
    expect(fair.status).toBe(FairStatus.ONGOING);
  });

  it('bitmiş ya da olmayan fuarda işlem yapmaz', async () => {
    const dto = { items: [{ item: 5, price: 1, quantity: 1 }] };
    const finished = setup({ status: FairStatus.FINISHED });
    await expect(finished.service.addItems(user, 1, dto)).rejects.toThrow(
      'Bu fuar bitirilmiş',
    );
    await expect(finished.service.finish(user, 1)).rejects.toThrow(
      'Bu fuar bitirilmiş',
    );
    const missing = setup({ exists: false });
    await expect(missing.service.finish(user, 1)).rejects.toThrow(
      NotFoundException,
    );
    expect(finished.accountingService.stockTransfer).not.toHaveBeenCalled();
  });

  it('ad değişince lokasyonun adı değişir, bitmiş fuarda da', async () => {
    const { service, locationService, websocketGateway } = setup({
      status: FairStatus.FINISHED,
    });
    await expect(
      service.update(user, 1, { name: 'CerModern' }),
    ).resolves.toEqual({ location: { name: 'CerModern' } });
    // Fuarın kendi adı "zaten var" sayılmaz
    expect(locationService.isNameInUse).toHaveBeenCalledWith(
      'CerModern',
      FAIR_LOCATION,
    );
    expect(locationService.updateLocation).toHaveBeenCalledWith(
      user,
      FAIR_LOCATION,
      { name: 'CerModern' },
    );
    expect(websocketGateway.emitFairChanged).toHaveBeenCalledTimes(1);
  });

  it('başka lokasyonun adını vermez', async () => {
    const { service, locationService } = setup();
    locationService.isNameInUse.mockResolvedValue({ _id: 2 });
    await expect(service.update(user, 1, { name: 'Neorama' })).rejects.toThrow(
      'Bu isimde bir lokasyon zaten var',
    );
    expect(locationService.updateLocation).not.toHaveBeenCalled();
  });

  it('silinen fuarın kalan stoğu depoya döner, lokasyonu arşivlenir', async () => {
    const { service, fair, accountingService, locationService } = setup({
      stocks: [
        { product: 'magical_athlete', location: FAIR_LOCATION, quantity: 9 },
        { product: 'magical_athlete', location: DEPOT, quantity: 38 },
      ],
    });
    await service.remove(user, 1);
    expect(accountingService.stockTransfer.mock.calls).toEqual([
      [user, FAIR_LOCATION, DEPOT, 'magical_athlete', 9],
    ]);
    expect(locationService.archiveFairLocation).toHaveBeenCalledWith(
      FAIR_LOCATION,
    );
    expect(fair.delete).toHaveBeenCalledTimes(1);
  });

  it('satışı olan fuarı silmez, bulunmayan fuarda hata verir', async () => {
    const sold = setup({ hasOrder: true });
    await expect(sold.service.remove(user, 1)).rejects.toThrow(
      'Satışı olan fuar silinemez',
    );
    expect(sold.accountingService.stockTransfer).not.toHaveBeenCalled();
    expect(sold.locationService.archiveFairLocation).not.toHaveBeenCalled();
    expect(sold.fair.delete).not.toHaveBeenCalled();
    const missing = setup({ exists: false });
    await expect(missing.service.remove(user, 1)).rejects.toThrow(
      NotFoundException,
    );
  });
});
