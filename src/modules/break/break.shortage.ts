import { HttpException, HttpStatus } from '@nestjs/common';
import { Model } from 'mongoose';
import { Shift } from '../shift/shift.schema';
import { RoleEnum } from '../user/user.dto';
import { VisitStatus } from '../visit/visit.dto';
import { Visit } from '../visit/visit.schema';
import { BreakTypeEnum } from './break.dto';
import { Break } from './break.schema';
import { isConcurrentBreak, MIN_STAFF_FOR_TWO_BREAKS } from './break.warning';

// The error code the panel gets when a break needs the warning confirmed:
// it then asks "still take a break?" with the names from the API, which are
// up to date even when the panel's own list of breaks is not.
export const BREAK_WARNING_REQUIRED = 'BREAK_WARNING_REQUIRED';

export type BreakShortage = {
  warning: 'lowStaff' | 'othersOnBreak';
  othersOnBreak: string[];
};

type ShortageUser = { _id: unknown; name?: string; role?: unknown };

export type BreakShortageDeps = {
  shiftModel: Model<Shift>;
  breakModel: Model<Break>;
  visitModel: Model<Visit>;
  findUsers: (ids: string[]) => Promise<ShortageUser[]>;
};

const roleId = (role: unknown) =>
  typeof role === 'object' && role !== null
    ? (role as { _id?: unknown })._id
    : role;

// Whether a new break of `user` leaves the cafe short of staff (see
// isConcurrentBreak), and who else is on a break. People outside operation
// and the shared kasa (counter) account count neither as on a break nor as
// in the cafe.
export async function findBreakShortage(
  deps: BreakShortageDeps,
  user: string,
  location: number,
  date: string,
): Promise<BreakShortage | null> {
  const [shift, breaks, visits] = await Promise.all([
    deps.shiftModel.findOne({ day: date, location }).select('shifts').lean(),
    deps.breakModel
      .find({
        location,
        date,
        user: { $ne: user },
        finishHour: { $exists: false },
        type: { $in: [BreakTypeEnum.BREAK, null] },
      })
      .select('user')
      .lean(),
    deps.visitModel
      .find({
        location,
        date,
        finishHour: { $exists: false },
        status: { $ne: VisitStatus.WRONG_ENTRY },
      })
      .select('user')
      .lean(),
  ]);
  const notCounted = new Set(
    (shift?.shifts ?? []).flatMap((s) => s.outsideOperationUsers ?? []),
  );
  const users = await deps.findUsers([
    ...new Set([...visits, ...breaks].map((record) => String(record.user))),
  ]);
  const nameOf = new Map<string, string>();
  for (const u of users) {
    nameOf.set(String(u._id), u.name ?? String(u._id));
    if (roleId(u.role) === RoleEnum.COUNTER) {
      notCounted.add(String(u._id));
    }
  }
  const counted = (records: { user: unknown }[]) => [
    ...new Set(
      records
        .map((record) => String(record.user))
        .filter((id) => !notCounted.has(id)),
    ),
  ];
  const onBreak = counted(breaks);
  const inCafe = counted(visits);
  if (!isConcurrentBreak(onBreak.length, inCafe.length)) {
    return null;
  }
  return {
    warning:
      inCafe.length < MIN_STAFF_FOR_TWO_BREAKS ? 'lowStaff' : 'othersOnBreak',
    othersOnBreak: onBreak.map((id) => nameOf.get(id) ?? id),
  };
}

export function breakWarningRequired(shortage: BreakShortage) {
  return new HttpException(
    {
      statusCode: HttpStatus.CONFLICT,
      code: BREAK_WARNING_REQUIRED,
      message: 'Others are on a break. Confirm to take a break anyway.',
      ...shortage,
    },
    HttpStatus.CONFLICT,
  );
}
