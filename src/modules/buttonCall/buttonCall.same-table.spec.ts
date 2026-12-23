import { cafeHour } from 'src/utils/cafeTime';
import { hourToSeconds } from './buttonCall.assignment';
import { ButtonCallAssignmentService } from './buttonCall.assignment.service';
import {
  AssignmentActionEnum,
  ButtonCallTypeEnum,
} from './dto/create-buttonCall.dto';

const query = (rows: unknown) => {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'sort']) {
    q[method] = () => q;
  }
  q.lean = async () => rows;
  return q;
};

const hourSecondsAgo = (seconds: number) => {
  const total = hourToSeconds(cafeHour()) - seconds;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(total / 3600))}:${pad(
    Math.floor((total % 3600) / 60),
  )}:${pad(total % 60)}`;
};

// One person per table: a table's call to order goes to the game master
// who has the table's game master call.
describe('ButtonCallAssignmentService same table', () => {
  function build({
    call = null as unknown,
    gmCall = null as unknown,
    orderCalls = [] as unknown[],
  }) {
    const buttonCallModel = {
      findById: jest.fn(() => query(call)),
      findOne: jest.fn(() => query(gmCall)),
      find: jest.fn(() => query(orderCalls)),
      findOneAndUpdate: jest.fn(async (filter, update) => ({
        ...(filter as object),
        ...(update as { $set: object }).$set,
      })),
    };
    const websocketGateway = { emitButtonCallChanged: jest.fn() };
    const eventEmitter = { emit: jest.fn() };
    const empty = {
      find: jest.fn(() => query([])),
      findOne: jest.fn(() => query(null)),
    };
    const service = new ButtonCallAssignmentService(
      buttonCallModel as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      websocketGateway as never,
      empty as never,
      empty as never,
      empty as never,
      eventEmitter as never,
      empty as never,
    );
    const findCandidates = jest
      .spyOn(service, 'findCandidates')
      .mockResolvedValue([]);
    return {
      service,
      buttonCallModel,
      websocketGateway,
      eventEmitter,
      findCandidates,
    };
  }

  const orderCall = {
    _id: 2,
    type: ButtonCallTypeEnum.ORDERCALL,
    tableName: '9',
    location: 2,
    date: '2026-12-23',
    declinedBy: [] as string[],
  };

  it("gives a table's order call to the table's game master", async () => {
    const { service, buttonCallModel, findCandidates } = build({
      call: orderCall,
      gmCall: { assignedTo: 'sarp' },
    });

    const assigned = await service.assign(2);

    expect(assigned?.assignedTo).toBe('sarp');
    expect(findCandidates).not.toHaveBeenCalled();
    expect(buttonCallModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        tableName: '9',
        type: ButtonCallTypeEnum.GAMEMASTERCALL,
        assignedTo: { $exists: true, $nin: [] },
        finishHour: { $exists: false },
      }),
    );
  });

  it('assigns as usual when the game master declined the order call', async () => {
    const { service, buttonCallModel, findCandidates } = build({
      call: { ...orderCall, declinedBy: ['sarp'] },
      gmCall: null,
    });

    await service.assign(2);

    expect(buttonCallModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        assignedTo: { $exists: true, $nin: ['sarp'] },
      }),
    );
    expect(findCandidates).toHaveBeenCalled();
  });

  it("doesn't look for a game master for the bar's ready orders call", async () => {
    const { service, buttonCallModel, findCandidates } = build({
      call: {
        ...orderCall,
        type: ButtonCallTypeEnum.ORDERREADYCALL,
        tableName: '44',
      },
    });

    await service.assign(2);

    expect(buttonCallModel.findOne).not.toHaveBeenCalled();
    expect(findCandidates).toHaveBeenCalled();
  });

  const gmCall = {
    type: ButtonCallTypeEnum.GAMEMASTERCALL,
    tableName: '9',
    location: 2,
    date: '2026-12-23',
    assignedTo: 'sarp',
  };

  it("moves the table's order call given to someone else less than a minute ago", async () => {
    const { service, buttonCallModel, websocketGateway, eventEmitter } = build({
      orderCalls: [
        { _id: 2, assignedTo: 'kerem', assignedHour: hourSecondsAgo(10) },
      ],
    });

    await (
      service as unknown as {
        moveSameTableOrderCalls: (call: unknown) => Promise<void>;
      }
    ).moveSameTableOrderCalls(gmCall);

    expect(buttonCallModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 2, assignedTo: 'kerem' }),
      expect.objectContaining({
        $set: expect.objectContaining({ assignedTo: 'sarp' }),
        $push: {
          assignmentHistory: expect.objectContaining({
            user: 'sarp',
            action: AssignmentActionEnum.ASSIGNED,
          }),
        },
      }),
      { new: true },
    );
    expect(websocketGateway.emitButtonCallChanged).toHaveBeenCalled();
    expect(eventEmitter.emit).toHaveBeenCalled();
  });

  it('leaves an order call that has been with someone else for a minute', async () => {
    const { service, buttonCallModel } = build({
      orderCalls: [
        { _id: 2, assignedTo: 'kerem', assignedHour: hourSecondsAgo(90) },
      ],
    });

    await (
      service as unknown as {
        moveSameTableOrderCalls: (call: unknown) => Promise<void>;
      }
    ).moveSameTableOrderCalls(gmCall);

    expect(buttonCallModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
