import { ForbiddenException } from '@nestjs/common';
import { RoleEnum } from '../user/user.dto';
import { User } from '../user/user.schema';

// Only managers and the bar chef see what a product costs us (unitPrice);
// everyone else gets the product list without it, so the cost can't be read
// from the API response either.
export const PRODUCT_COST_ROLES: number[] = [
  RoleEnum.MANAGER,
  RoleEnum.BARCHEF,
];

export function canSeeProductCosts(user?: User): boolean {
  const roleId = user?.role?._id;
  return roleId !== undefined && PRODUCT_COST_ROLES.includes(roleId);
}

// Products come from Redis (plain objects) or Mongo (documents); returns
// copies without unitPrice and leaves the cached objects untouched.
export function hideProductCosts<T>(products: T[], user?: User): T[] {
  if (canSeeProductCosts(user) || !Array.isArray(products)) return products;
  return products.map((product) => {
    const plain =
      product && typeof (product as any).toObject === 'function'
        ? (product as any).toObject()
        : { ...(product as any) };
    delete plain.unitPrice;
    return plain as T;
  });
}

// Expenses and vendor payments carry purchase prices. Other roles only get
// the ones paid in cash (the checkout balances the till with them) and the
// ones they entered themselves, so they can see that their entry was saved.
export const CHECKOUT_PAYMENT_METHOD = 'cash';

export function onlyCashFor<
  T extends { paymentMethod?: unknown; user?: unknown },
>(records: T[], user?: User): T[] {
  if (canSeeProductCosts(user) || !Array.isArray(records)) return records;
  return records.filter(
    (record) =>
      record?.paymentMethod === CHECKOUT_PAYMENT_METHOD ||
      (user?._id !== undefined && record?.user === user._id),
  );
}

// Mongo $match fragment with the same rule, for expense queries.
export function expenseVisibilityMatch(user?: User): Record<string, unknown> {
  if (canSeeProductCosts(user)) return {};
  const visible: Record<string, unknown>[] = [
    { paymentMethod: CHECKOUT_PAYMENT_METHOD },
  ];
  if (user?._id !== undefined) visible.push({ user: user._id });
  return { $and: [{ $or: visible }] };
}

export function assertCanSeeProductCosts(user?: User) {
  if (!canSeeProductCosts(user)) {
    throw new ForbiddenException('Only managers can see costs');
  }
}
