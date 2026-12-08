import { HttpException } from '@nestjs/common';
import {
  AssignmentStatusEnum,
  AssignmentTypeEnum,
} from '../assignment/assignment.dto';
import { GAME_ASSIGNMENT_LEARNED } from '../assignment/assignment.events';
import { RoleEnum } from './user.dto';
import { UserService } from './user.service';

jest.mock('../game/game.service', () => ({ GameService: class {} }));
jest.mock('../gameplay/gameplay.service', () => ({
  GameplayService: class {},
}));
jest.mock('../assignment/assignment.service', () => ({
  AssignmentService: class {},
}));
jest.mock('../activity/activity.service', () => ({
  ActivityService: class {},
}));
jest.mock('../websocket/websocket.gateway', () => ({
  AppWebSocketGateway: class {},
}));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));

describe('UserService game learning verification', () => {
  let assignment: Record<string, any>;
  let userDoc: Record<string, any>;
  let assignmentService: { findById: jest.Mock; updateAssignment: jest.Mock };
  let eventEmitter: { emit: jest.Mock };
  let service: UserService;

  const gm = (id: string, role = RoleEnum.GAMEMASTER) =>
    ({ _id: id, role: { _id: role } } as any);

  beforeEach(() => {
    assignment = {
      _id: 7,
      title: 'Sky Team',
      assignmentType: AssignmentTypeEnum.GAME_LEARNING,
      assignedTo: 'kadir',
      verifier: 'oyku',
      subject: { entityType: 'game', entityId: 373106 },
      status: AssignmentStatusEnum.ASSIGNED,
    };
    userDoc = {
      _id: 'kadir',
      name: 'Kadir',
      userGames: [],
      save: jest.fn().mockResolvedValue(undefined),
    };
    assignmentService = {
      findById: jest.fn().mockImplementation(async () => assignment),
      updateAssignment: jest
        .fn()
        .mockImplementation(async (_id: number, update: any) => {
          assignment = { ...assignment, ...update };
          return assignment;
        }),
    };
    eventEmitter = { emit: jest.fn() };
    const userModel = {
      findById: jest.fn().mockImplementation(() => {
        const result: any = Promise.resolve(userDoc);
        result.populate = () => Promise.resolve(userDoc);
        result.select = () => ({ lean: () => Promise.resolve(userDoc) });
        return result;
      }),
      findOne: jest.fn().mockResolvedValue({}),
    };
    jest
      .spyOn(UserService.prototype as any, 'checkDefaultUser')
      .mockImplementation(() => undefined);
    service = new UserService(
      userModel as never,
      {} as never,
      {
        getGameById: jest.fn().mockResolvedValue({ toObject: () => ({}) }),
      } as never,
      {} as never,
      assignmentService as never,
      { addActivity: jest.fn().mockResolvedValue(undefined) } as never,
      { emitUserChanged: jest.fn(), emitAssignmentChanged: jest.fn() } as never,
      {} as never,
      eventEmitter as never,
    );
  });

  it('lets the assignment verifier GM verify it', async () => {
    assignment.learnedAt = new Date('2026-12-10');
    await service.verifyGameLearningTask(gm('oyku'), 7, true);
    expect(assignment.status).toBe(AssignmentStatusEnum.COMPLETED);
    expect(assignment.verifiedBy).toBe('oyku');
    expect(userDoc.userGames).toEqual([
      { game: 373106, learnDate: '2026-12-10' },
    ]);
  });

  it('refuses a GM who is not the verifier', async () => {
    assignment.learnedAt = new Date('2026-12-10');
    await expect(
      service.verifyGameLearningTask(gm('sarp'), 7, true),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('still lets managers and game managers verify', async () => {
    assignment.learnedAt = new Date('2026-12-10');
    await service.verifyGameLearningTask(
      gm('kemal', RoleEnum.GAMEMANAGER),
      7,
      true,
    );
    expect(assignment.verifiedBy).toBe('kemal');
  });

  it('never lets the assignee verify their own assignment', async () => {
    assignment.verifier = 'kadir';
    assignment.learnedAt = new Date('2026-12-10');
    await expect(
      service.verifyGameLearningTask(gm('kadir'), 7, true),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('notifies the verifier when the assignee marks it learned', async () => {
    await service.completeGameLearningTask(gm('kadir'), 7, '2026-12-10', true);
    expect(assignment.status).toBe(AssignmentStatusEnum.IN_PROGRESS);
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      GAME_ASSIGNMENT_LEARNED,
      expect.objectContaining({
        assignmentId: 7,
        verifier: 'oyku',
        assignedToName: 'Kadir',
      }),
    );
  });

  it('auto-verifies when the assignment has autoVerify', async () => {
    assignment.verifier = undefined;
    assignment.autoVerify = true;
    await service.completeGameLearningTask(gm('kadir'), 7, '2026-12-10', true);
    expect(assignment.status).toBe(AssignmentStatusEnum.COMPLETED);
    expect(assignment.verifiedBy).toBe('kadir');
    expect(userDoc.userGames).toHaveLength(1);
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });
});
