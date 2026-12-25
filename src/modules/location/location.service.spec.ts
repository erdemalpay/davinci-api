import { LocationService } from './location.service';

describe('LocationService archiving', () => {
  const setup = ({
    location = { _id: 10, type: [2] } as any,
    stockLeft = null as any,
    fallback = null as any,
  } = {}) => {
    const stocks = { findOne: jest.fn().mockResolvedValue(stockLeft) };
    const model = {
      findById: jest.fn().mockResolvedValue(location),
      exists: jest.fn().mockResolvedValue(fallback),
      findByIdAndUpdate: jest.fn().mockResolvedValue(location),
      db: { collection: jest.fn().mockReturnValue(stocks) },
    };
    const gateway = { emitLocationChanged: jest.fn() };
    const service = new LocationService(
      model as any,
      gateway as any,
      {} as any,
    );
    return { service, model, stocks };
  };
  const archive = (service: LocationService, id: any = 10) =>
    service.updateLocation({} as any, id, { isArchived: true });

  it('archives an empty stock location', async () => {
    const { service, model, stocks } = setup();
    // the id comes from the URL as a string
    await archive(service, '10');
    expect(stocks.findOne).toHaveBeenCalledWith({
      location: 10,
      quantity: { $ne: 0 },
    });
    expect(model.findByIdAndUpdate).toHaveBeenCalled();
  });

  it.each([
    ['still has stock', { stockLeft: { _id: 'x', quantity: 3 } }],
    ['is a store', { location: { _id: 2, type: [1, 2] } }],
    ['is online', { location: { _id: 4, type: [3] } }],
    ['is a fallback of another', { fallback: { _id: 2 } }],
    ['does not exist', { location: null }],
  ])('refuses a location that %s', async (_name, options) => {
    const { service, model } = setup(options as any);
    await expect(archive(service)).rejects.toThrow();
    expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it('brings an archived location back without checks', async () => {
    const { service, model } = setup({ stockLeft: { quantity: 1 } });
    await service.updateLocation({} as any, 10, { isArchived: false });
    expect(model.findById).not.toHaveBeenCalled();
    expect(model.findByIdAndUpdate).toHaveBeenCalled();
  });
});

describe('LocationService fair location', () => {
  it('opens a location that holds stock and sells, hidden from table orders', async () => {
    const model = { create: jest.fn().mockResolvedValue({ _id: 17 }) };
    const gateway = { emitLocationChanged: jest.fn() };
    const service = new LocationService(
      model as never,
      gateway as never,
      {} as never,
    );
    await expect(service.createFairLocation('CerModern')).resolves.toEqual({
      _id: 17,
    });
    expect(model.create).toHaveBeenCalledWith({
      name: 'CerModern',
      type: [2, 3],
      active: true,
      isVisibleInOrder: false,
      isVisibleInBaseQuantity: false,
    });
    expect(gateway.emitLocationChanged).toHaveBeenCalledTimes(1);
  });

  it('archives the location of a finished or deleted fair and frees its name', async () => {
    const model = {
      findByIdAndUpdate: jest.fn(),
      exists: jest.fn().mockResolvedValue(null),
    };
    const gateway = { emitLocationChanged: jest.fn() };
    const service = new LocationService(
      model as never,
      gateway as never,
      {} as never,
    );
    await service.archiveFairLocation(17);
    expect(model.findByIdAndUpdate).toHaveBeenCalledWith(17, {
      isArchived: true,
    });
    expect(gateway.emitLocationChanged).toHaveBeenCalledTimes(1);

    await service.isNameInUse('CerModern', 18);
    expect(model.exists).toHaveBeenCalledWith({
      name: 'CerModern',
      isArchived: { $ne: true },
      _id: { $ne: 18 },
    });
  });
});
