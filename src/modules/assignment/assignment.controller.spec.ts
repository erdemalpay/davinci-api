import { HttpException } from '@nestjs/common';
import { RoleEnum } from '../user/user.dto';
import { User } from '../user/user.schema';
import { assertAssignmentManager } from './assignment.controller';

const userWithRole = (role: number) =>
  ({ _id: 'u', role: { _id: role } } as unknown as User);

describe('assertAssignmentManager', () => {
  it('allows managers', () => {
    expect(() =>
      assertAssignmentManager(userWithRole(RoleEnum.MANAGER)),
    ).not.toThrow();
  });

  it.each([RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER, RoleEnum.PUBLICRELATION])(
    'rejects role %s',
    (role) => {
      expect(() => assertAssignmentManager(userWithRole(role))).toThrow(
        HttpException,
      );
    },
  );

  it('rejects a missing user', () => {
    expect(() => assertAssignmentManager(undefined)).toThrow(HttpException);
  });
});
