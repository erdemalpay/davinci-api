import { RoleEnum } from '../user/user.dto';
import { User } from '../user/user.schema';
import { ForbiddenException } from '@nestjs/common';
import {
  assertCanSeeProductCosts,
  canSeeProductCosts,
  expenseVisibilityMatch,
  hideProductCosts,
  onlyCashFor,
} from './productCostVisibility';

const userWithRole = (role: number) =>
  ({ role: { _id: role } } as unknown as User);

describe('productCostVisibility', () => {
  const products = [
    { _id: 'catan', name: 'Catan', unitPrice: 900 },
    { _id: 'azul', name: 'Azul', unitPrice: 700 },
  ];

  it('keeps unit prices for managers and the bar chef only', () => {
    for (const role of [RoleEnum.MANAGER, RoleEnum.BARCHEF]) {
      expect(canSeeProductCosts(userWithRole(role))).toBe(true);
      expect(hideProductCosts(products, userWithRole(role))).toBe(products);
    }
    for (const role of [
      RoleEnum.GAMEMANAGER,
      RoleEnum.OPERATIONSASISTANT,
      RoleEnum.BARISTA,
      RoleEnum.COUNTER,
    ]) {
      expect(canSeeProductCosts(userWithRole(role))).toBe(false);
    }
  });

  it('removes unit prices for other roles without touching the cached list', () => {
    const result = hideProductCosts(
      products,
      userWithRole(RoleEnum.GAMEMASTER),
    );
    expect(result).toEqual([
      { _id: 'catan', name: 'Catan' },
      { _id: 'azul', name: 'Azul' },
    ]);
    expect(products[0].unitPrice).toBe(900);
  });

  it('removes unit prices when there is no user', () => {
    expect(hideProductCosts(products, undefined)[0]).not.toHaveProperty(
      'unitPrice',
    );
  });

  it('converts Mongo documents before removing the price', () => {
    const doc = {
      toObject: () => ({ _id: 'catan', name: 'Catan', unitPrice: 900 }),
    };
    expect(hideProductCosts([doc], userWithRole(RoleEnum.BARISTA))).toEqual([
      { _id: 'catan', name: 'Catan' },
    ]);
  });
});

describe('expense and payment visibility for non-managers', () => {
  const records = [
    { _id: 1, paymentMethod: 'cash', user: 'ayse', amount: 100 },
    { _id: 2, paymentMethod: 'bank_transfer', user: 'mehmet', amount: 5000 },
    { _id: 3, paymentMethod: 'odenmedi_', user: 'ayse', amount: 800 },
  ];
  const ayse = {
    _id: 'ayse',
    role: { _id: RoleEnum.GAMEMASTER },
  } as unknown as User;

  it('keeps every record for managers and the bar chef', () => {
    for (const role of [RoleEnum.MANAGER, RoleEnum.BARCHEF]) {
      expect(onlyCashFor(records, userWithRole(role))).toBe(records);
      expect(expenseVisibilityMatch(userWithRole(role))).toEqual({});
    }
  });

  it("keeps cash records and the user's own entries for other roles", () => {
    expect(onlyCashFor(records, ayse).map((r) => r._id)).toEqual([1, 3]);
    expect(expenseVisibilityMatch(ayse)).toEqual({
      $and: [{ $or: [{ paymentMethod: 'cash' }, { user: 'ayse' }] }],
    });
  });

  it('keeps only cash records without a user', () => {
    expect(onlyCashFor(records, undefined).map((r) => r._id)).toEqual([1]);
    expect(expenseVisibilityMatch(undefined)).toEqual({
      $and: [{ $or: [{ paymentMethod: 'cash' }] }],
    });
  });

  it('blocks cost endpoints for non-managers', () => {
    expect(() =>
      assertCanSeeProductCosts(userWithRole(RoleEnum.MANAGER)),
    ).not.toThrow();
    expect(() =>
      assertCanSeeProductCosts(userWithRole(RoleEnum.GAMEMANAGER)),
    ).toThrow(ForbiddenException);
  });
});
