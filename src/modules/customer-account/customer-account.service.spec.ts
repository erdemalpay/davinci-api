import {
  CustomerAccountService,
  SEND_LIMITS,
} from './customer-account.service';

jest.mock('../shopify/shopify.service', () => ({ ShopifyService: class {} }));

const DAY = 24 * 60 * 60 * 1000;
const PHONE = '+905321234567';
const owner = (daysAway: number) => ({
  _id: 1,
  phone: PHONE,
  name: 'Işıl',
  surname: 'Çınar',
  lastSeenAt: new Date(Date.now() - daysAway * DAY),
});

function build({ account = null, needsSms = false, sent = 1 }: any = {}) {
  let login: any;
  const codeModel = {
    replaceOne: jest.fn(async (_filter, doc) => {
      if (login) throw { code: 11000 };
      login = doc;
    }),
    findOneAndUpdate: jest.fn(async (filter) =>
      login &&
      login.attempts < 5 &&
      (!filter.ticketHash || filter.ticketHash === login.ticketHash)
        ? { ...login, attempts: login.attempts++ }
        : null,
    ),
    updateOne: jest.fn(async (_filter, { $set }) => {
      login = { ...login, ...$set };
      return { modifiedCount: 1 };
    }),
    deleteOne: jest.fn(async () => {
      login = undefined;
      return { deletedCount: 1 };
    }),
  };
  const accountModel = {
    findOne: jest.fn(async () => account),
    create: jest.fn(async (doc) => ({ _id: 2, ...doc })),
    updateOne: jest.fn(async () => undefined),
  };
  const sessionModel = {
    create: jest.fn(async () => undefined),
    deleteMany: jest.fn(async () => undefined),
  };
  const sender = {
    createCode: () => '123456',
    needsSms: () => needsSms,
    send: jest.fn(async () => undefined),
  };
  const service = new CustomerAccountService(
    accountModel as never,
    sessionModel as never,
    codeModel as never,
    {} as never,
    { increment: jest.fn(async () => sent) } as never,
    sender as never,
  );
  return { service, accountModel, sessionModel, sender };
}

describe('CustomerAccountService', () => {
  it.each(['0312 286 78 60', '+49 151 2345678', 'abc'])(
    'sends no code to %s',
    async (phone) => {
      const { service } = build();
      await expect(service.requestCode(phone, 'ip')).rejects.toMatchObject({
        status: 400,
      });
    },
  );

  it('does not send a second code right away', async () => {
    const { service } = build();
    await service.requestCode(PHONE, 'ip');
    await expect(service.requestCode(PHONE, 'ip')).rejects.toMatchObject({
      status: 429,
    });
  });

  it('stops sending SMS over the limit', async () => {
    const { service, sender } = build({
      needsSms: true,
      sent: SEND_LIMITS.totalPerDay + 1,
    });
    await expect(service.requestCode(PHONE, 'ip')).rejects.toMatchObject({
      status: 429,
    });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('logs a returning customer in with the code alone', async () => {
    const { service } = build({ account: owner(10) });
    await service.requestCode('0532 123 45 67', 'ip');

    expect(await service.verifyCode(PHONE, '123456')).toMatchObject({
      status: 'loggedIn',
      customer: { id: 1 },
    });
  });

  it('gives up after five wrong codes', async () => {
    const { service } = build({ account: owner(10) });
    await service.requestCode(PHONE, 'ip');
    for (let i = 0; i < 5; i++) {
      await expect(service.verifyCode(PHONE, '000000')).rejects.toBeDefined();
    }
    await expect(service.verifyCode(PHONE, '123456')).rejects.toMatchObject({
      status: 400,
    });
  });

  describe('when the number was unused for long', () => {
    async function dormantLogin() {
      const setup = build({ account: owner(200) });
      await setup.service.requestCode(PHONE, 'ip');
      const result = await setup.service.verifyCode(PHONE, '123456');
      expect(result).toMatchObject({
        status: 'nameRequired',
        existingAccount: true,
      });
      return { ...setup, ticket: (result as { ticket: string }).ticket };
    }

    it('returns the account to the owner, however the name is typed', async () => {
      const { service, ticket } = await dormantLogin();
      expect(
        await service.completeLogin({
          phone: PHONE,
          ticket,
          name: 'ISIL',
          surname: 'cinar',
        }),
      ).toMatchObject({ customer: { id: 1 } });
    });

    it('never opens it to someone else', async () => {
      const { service, ticket, sessionModel } = await dormantLogin();
      const other = { phone: PHONE, ticket, name: 'Ali', surname: 'Kaya' };

      await expect(service.completeLogin(other)).rejects.toMatchObject({
        status: 409,
      });
      expect(
        await service.completeLogin({ ...other, startFresh: true }),
      ).toMatchObject({ customer: { id: 2, name: 'Ali' } });
      expect(sessionModel.deleteMany).toHaveBeenCalledWith({ customer: 1 });
    });
  });
});
