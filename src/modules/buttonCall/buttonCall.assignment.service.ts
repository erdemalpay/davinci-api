import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { format, subDays } from 'date-fns';
import { Model } from 'mongoose';
import {
  BUSY_STATE_STARTED_ON_DECLINE,
  BusyStateStartedEvent,
  STAFF_AVAILABILITY_CHANGED,
} from '../../lib/events';
import { BreakTypeEnum } from '../break/break.dto';
import {
  breakWarningRequired,
  findBreakShortage,
} from '../break/break.shortage';
import { Break } from '../break/break.schema';
import { Gameplay } from '../gameplay/gameplay.schema';
import { GameplayTime } from '../gameplaytime/gameplaytime.schema';
import { Location } from '../location/location.schema';
import { Middleman } from '../middleman/middleman.schema';
import { findMiddlemanShares } from '../middleman/middlemanShare';
import {
  MiddlemanPlan,
  MiddlemanPlanSource,
  setMiddlemanPlan,
} from '../middleman/middlemanPlan.schema';
import { OrderStatus } from '../order/order.dto';
import { Order } from '../order/order.schema';
import { Shift } from '../shift/shift.schema';
import { TableTypes } from '../table/table.dto';
import { Table } from '../table/table.schema';
import { OPT_IN_GAME_CALL_ROLES, RoleEnum } from '../user/user.dto';
import { UpstairsDuty } from '../upstairsDuty/upstairsDuty.schema';
import { User } from '../user/user.schema';
import { VisitStatus } from '../visit/visit.dto';
import { Visit } from '../visit/visit.schema';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import {
  AssignmentCandidate,
  AssignmentRequest,
  best,
  cafeDaySeconds,
  DUTY_HELPS_DOWNSTAIRS_UP_TO,
  findGameSpecialists,
  findOutsideOperationStaff,
  findScheduledStaff,
  findServiceStaff,
  sparingSpecialists,
  findMiddlemanHoursStaff,
  findShiftEnds,
  hourToSeconds,
  isMiddlemanHours,
  isRestingAfterMiddleman,
  isFixedUpstairsDutyDay,
  isUpstairsTableName,
  leavingTooSoonFor,
  LAST_RESORT_AFTER_WAITING_SECONDS,
  MIDDLEMAN_MIN_GAME_MASTERS,
  MIDDLEMAN_SHARE_DAYS,
  pickAssignee,
  pickAssigneeByTier,
  pickPlannedMiddleman,
  recentExplanationRate,
  toAssignmentEvents,
  UPSTAIRS_DUTY_ROTATE_SECONDS,
  upstairsDutyCanTake,
  upstairsDutyChange,
  upstairsTableCount,
} from './buttonCall.assignment';
import {
  ASSIGNED_CALL_TYPES,
  AssignmentActionEnum,
  ButtonCallActionEnum,
  ButtonCallTypeEnum,
  CallReportQueryDto,
  ChangeGmCallRequestDto,
  TableNoticeActionEnum,
  TableNoticeDto,
  DeclineButtonCallDto,
  DeclineReasonEnum,
  GameAvailabilityStatus,
  GmCallReasonEnum,
  isServiceCallType,
} from './dto/create-buttonCall.dto';
import { ButtonCall } from './schemas/buttonCall.schema';
import { cafeHour, cafeStartOfToday, cafeToday } from 'src/utils/cafeTime';
import { breakStartLockKey, withKeyedLock } from 'src/utils/keyedLock';

// Who can get which call, in tiers (lower tiers are asked first).
//
// Game master calls: game masters, then the game manager, then managers
// who opted in for the day and a game manager marked outside operation. A
// game master marked service staff for the day gets none.
//
// The day's middleman is planned at the start of the day: of the game
// masters and game managers working between 14:00 and 22:00, whoever was
// the middleman for the smallest share of their time worked lately, those
// who know many more games than the others spared (pickPlannedMiddleman). From 14:00, while at least
// two of them are in the cafe, the system makes them the middleman once
// the waiting calls are assigned; while they aren't there yet or are busy,
// the first one left free stands in. Someone who takes the role themselves
// becomes the day's middleman. With fewer than two game masters in the cafe
// the role ends until there are two again.
//
// The middleman gets no call, except an explanation or a question about a
// game nobody else in the cafe knows while another game master is free:
// then they go, and the free game master stands in as middleman until
// they're back. As a last resort, when nobody else can take it, the
// middleman also gets a downstairs service call right away and a game
// master call that has waited 3 minutes. A middleman who goes to a call
// (assigned or taken over) or becomes busy (a break, a payment, ...) is
// away: the first game master left free with no call to take stands in
// until they're back. The upstairs duty stands in only when nobody else is
// free, so that the middle isn't left empty: their duty ends meanwhile and
// goes to the next one left free (see updateUpstairsDuty). Someone who ends
// the role by hand gets calls like anyone else while a stand-in keeps it for
// them.
// There is no middleman from 22:00.
//
// The upstairs duty ("Üstçü") gets the upstairs tables' game master and
// service calls first. While at most 10 upstairs tables are open, they
// also get a downstairs call nobody else can take, before the middleman.
//
// Service calls (a table calling to order, or the bar calling for ready
// orders to be taken): service staff (service role or the GM marked service staff
// for the day), then game masters, then the game manager, then baristas,
// then the bar chef running the bar. Never the middleman.
//
// A barista helps only when no order is being prepared, nobody is at a
// table for a service call (they'll likely bring an order) and the table is
// downstairs. The bar chef runs the bar only on days they are marked
// outside operation; any other day they work as a barista. The bar chef
// running the bar gets a call only once it has waited 2 minutes and still
// nobody else can take it.
//
// Nobody else marked outside operation for the day gets any call.
const SERVICE_CALL_ROLES = [
  RoleEnum.SERVICE,
  RoleEnum.GAMEMASTER,
  RoleEnum.GAMEMANAGER,
  RoleEnum.BARISTA,
  RoleEnum.BARCHEF,
];

// Game masters and game managers; managers only on a day they opted in.
// Compared with everyone explaining games in the cafe today, busy or not,
// so the specialist doesn't change with who is free right now.
function gameSpecialistsAmong(
  users: { _id: unknown; userGames?: { game: unknown }[] }[],
  serviceStaff: Set<string>,
  outsideOperation: Set<string>,
) {
  return findGameSpecialists(
    new Map(
      users
        .filter(
          (user) =>
            !serviceStaff.has(String(user._id)) &&
            !outsideOperation.has(String(user._id)),
        )
        .map((user) => [
          String(user._id),
          new Set((user.userGames ?? []).map((ug) => Number(ug.game))).size,
        ]),
    ),
  );
}

function gameMasterCallRoleFilter(date: string) {
  return {
    $or: [
      { role: { $in: [RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER] } },
      {
        role: { $in: OPT_IN_GAME_CALL_ROLES },
        'settings.includeInGameAssignmentsDate': date,
      },
    ],
  };
}

// The exceptions to "outside operation gets no call": a game manager may
// still take game master calls, and the bar chef (running the bar) service
// calls, as the very last resort.
const takesCallsOutsideOperation = (role: number, isServiceCall: boolean) =>
  isServiceCall ? role === RoleEnum.BARCHEF : role === RoleEnum.GAMEMANAGER;

// Before everyone else for the upstairs tables.
const UPSTAIRS_DUTY_TIER = -1;

// The middleman goes back once their call is closed and they aren't
// explaining a game; the delay leaves time for the explanation to start.
const HAND_BACK_AFTER_SECONDS = 60;

// A table's call to order moves to the game master assigned to the same
// table only if it went to someone else less than this long ago.
const SAME_TABLE_MOVE_WITHIN_SECONDS = 60;

function gmCallTier(role: number, isLastResort: boolean) {
  if (OPT_IN_GAME_CALL_ROLES.includes(role) || isLastResort) return 2;
  if (role === RoleEnum.GAMEMANAGER) return 1;
  return 0;
}

// The bar chef running the bar (marked outside operation for the day).
const BAR_CHEF_RUNNING_BAR_TIER = 4;
const BAR_CHEF_AFTER_WAITING_SECONDS = 2 * 60;

function serviceCallTier(
  role: number,
  isServiceStaff: boolean,
  actsAsBarista: boolean,
) {
  if (isServiceStaff || role === RoleEnum.SERVICE) return 0;
  if (actsAsBarista) return 3;
  switch (role) {
    case RoleEnum.GAMEMASTER:
      return 1;
    case RoleEnum.GAMEMANAGER:
      return 2;
    default:
      return BAR_CHEF_RUNNING_BAR_TIER;
  }
}

const waitedSeconds = (createdAt?: Date) =>
  createdAt ? (Date.now() - new Date(createdAt).getTime()) / 1000 : 0;

const isAssignedCallType = (type?: string) =>
  ASSIGNED_CALL_TYPES.includes(type as ButtonCallTypeEnum);

// A decline because of something else to do puts the person in that busy
// state (a break-like record) so they get no other call meanwhile.
const BUSY_STATE_FOR_DECLINE: Partial<
  Record<DeclineReasonEnum, BreakTypeEnum>
> = {
  [DeclineReasonEnum.BREAK]: BreakTypeEnum.BREAK,
  [DeclineReasonEnum.TAKING_PAYMENT]: BreakTypeEnum.TAKING_PAYMENT,
  [DeclineReasonEnum.WC]: BreakTypeEnum.WC,
  [DeclineReasonEnum.WAREHOUSE]: BreakTypeEnum.WAREHOUSE,
  [DeclineReasonEnum.BAR_CLEANING]: BreakTypeEnum.BAR_CLEANING,
  [DeclineReasonEnum.RECOMMENDING_GAME]: BreakTypeEnum.RECOMMENDING_GAME,
  [DeclineReasonEnum.PREPARING_ORDER]: BreakTypeEnum.PREPARING_ORDER,
  [DeclineReasonEnum.OTHER]: BreakTypeEnum.OTHER,
};

type CallInfo = Pick<
  ButtonCall,
  'tableName' | 'location' | 'date' | 'gmCallReason' | 'game' | 'declinedBy'
>;

type MiddlemanRecord = {
  _id: number;
  user: unknown;
  location: unknown;
  date: string;
};

// A middleman record that is there, not away on a call or busy.
const NOT_AWAY = {
  awayOnCall: { $exists: false },
  awayOnBreak: { $exists: false },
};
const AWAY = {
  $or: [{ awayOnCall: { $exists: true } }, { awayOnBreak: { $exists: true } }],
};
const isAway = (record: { awayOnCall?: number; awayOnBreak?: number }) =>
  record.awayOnCall !== undefined || record.awayOnBreak !== undefined;

const today = cafeToday;
const nowHour = () => cafeHour();

// Assigns game master calls to the most suitable available game master.
@Injectable()
export class ButtonCallAssignmentService {
  private readonly logger = new Logger(ButtonCallAssignmentService.name);
  // Assignments run one at a time so that two calls created, declined or
  // retried at the same moment can't both pick the same free person.
  private assignmentQueue: Promise<unknown> = Promise.resolve();
  private isPendingRunScheduled = false;

  constructor(
    @InjectModel(ButtonCall.name)
    private readonly buttonCallModel: Model<ButtonCall>,
    @InjectModel(Visit.name) private readonly visitModel: Model<Visit>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Break.name) private readonly breakModel: Model<Break>,
    @InjectModel(Middleman.name)
    private readonly middlemanModel: Model<Middleman>,
    @InjectModel(GameplayTime.name)
    private readonly gameplayTimeModel: Model<GameplayTime>,
    @InjectModel(Gameplay.name)
    private readonly gameplayModel: Model<Gameplay>,
    @InjectModel(Shift.name) private readonly shiftModel: Model<Shift>,
    @InjectModel(Table.name) private readonly tableModel: Model<Table>,
    private readonly websocketGateway: AppWebSocketGateway,
    @InjectModel(Location.name)
    private readonly locationModel: Model<Location>,
    @InjectModel(Order.name) private readonly orderModel: Model<Order>,
    @InjectModel(UpstairsDuty.name)
    private readonly upstairsDutyModel: Model<UpstairsDuty>,
    private readonly eventEmitter: EventEmitter2,
    @InjectModel(MiddlemanPlan.name)
    private readonly middlemanPlanModel: Model<MiddlemanPlan>,
  ) {}

  // Tries to assign an open, unassigned game master call. Leaves the call
  // unassigned when nobody is available; it is retried when someone becomes
  // available, and by the cron as a fallback.
  assign(callId: number): Promise<ButtonCall | null> {
    const run = this.assignmentQueue.then(() => this.assignNow(callId));
    this.assignmentQueue = run.catch(() => undefined);
    return run;
  }

  private async assignNow(callId: number): Promise<ButtonCall | null> {
    const call = await this.buttonCallModel.findById(callId).lean();
    if (
      !call ||
      !isAssignedCallType(call.type) ||
      call.finishHour ||
      call.assignedTo
    ) {
      return null;
    }

    const hour = nowHour();
    // A table calling to order while a game master is on their way to it
    // (or explaining there) gets that same game master: one person per
    // table, and a game master can take the order too.
    const sameTableGameMaster = await this.findSameTableGameMaster(call);
    if (sameTableGameMaster) {
      return this.assignTo(call._id, sameTableGameMaster, hour);
    }
    const candidates = await this.findCandidates(
      call.location,
      call.date,
      hour,
      call.declinedBy ?? [],
      call.type as ButtonCallTypeEnum,
      call.tableName,
      call.gmCallReason,
    );
    const request = isServiceCallType(call.type)
      ? {}
      : await this.buildRequest(call);
    // The bar chef running the bar waits until the call has waited 2
    // minutes; the cron retries it meanwhile.
    const barChefMayTakeIt =
      waitedSeconds((call as { createdAt?: Date }).createdAt) >=
      BAR_CHEF_AFTER_WAITING_SECONDS;
    let userId = pickAssigneeByTier(
      barChefMayTakeIt
        ? candidates
        : candidates.filter((c) => c.tier !== BAR_CHEF_RUNNING_BAR_TIER),
      request,
    );
    let standIn: { middleman: MiddlemanRecord; user: string } | undefined;
    if (!userId) {
      standIn = await this.findMiddlemanStandIn(call, request, candidates);
      userId = standIn && String(standIn.middleman.user);
    }
    if (!userId) {
      userId = await this.pickLastResort(call, request, hour);
    }
    if (!userId) {
      return null;
    }

    const assigned = await this.buttonCallModel.findOneAndUpdate(
      {
        _id: callId,
        finishHour: { $exists: false },
        assignedTo: { $exists: false },
      },
      {
        $set: { assignedTo: userId, assignedHour: hour },
        $unset: { explainerUnavailable: '' },
        $push: {
          assignmentHistory: {
            user: userId,
            action: AssignmentActionEnum.ASSIGNED,
            hour,
          },
        },
      },
      { new: true },
    );
    if (assigned) {
      if (standIn) {
        await this.startStandIn(standIn.middleman, standIn.user, assigned);
      } else {
        await this.leaveMiddlemanRole(userId, assigned);
      }
      this.websocketGateway.emitButtonCallChanged(
        assigned,
        ButtonCallActionEnum.ASSIGN,
      );
      await this.moveSameTableOrderCalls(assigned);
    }
    return assigned;
  }

  // The game master with the table's open game master call, unless they
  // declined this call. Only for a table's own call to order.
  private async findSameTableGameMaster(
    call: Pick<
      ButtonCall,
      'type' | 'tableName' | 'location' | 'date' | 'declinedBy'
    >,
  ): Promise<string | undefined> {
    if (call.type !== ButtonCallTypeEnum.ORDERCALL || !call.tableName) {
      return undefined;
    }
    const gmCall = await this.buttonCallModel
      .findOne({
        location: call.location,
        date: call.date,
        tableName: call.tableName,
        type: ButtonCallTypeEnum.GAMEMASTERCALL,
        assignedTo: { $exists: true, $nin: call.declinedBy ?? [] },
        finishHour: { $exists: false },
      })
      .sort({ _id: -1 })
      .select('assignedTo')
      .lean();
    return gmCall ? String(gmCall.assignedTo) : undefined;
  }

  private async assignTo(callId: number, userId: string, hour: string) {
    const assigned = await this.buttonCallModel.findOneAndUpdate(
      {
        _id: callId,
        finishHour: { $exists: false },
        assignedTo: { $exists: false },
      },
      {
        $set: { assignedTo: userId, assignedHour: hour },
        $unset: { explainerUnavailable: '' },
        $push: {
          assignmentHistory: {
            user: userId,
            action: AssignmentActionEnum.ASSIGNED,
            hour,
          },
        },
      },
      { new: true },
    );
    if (assigned) {
      this.websocketGateway.emitButtonCallChanged(
        assigned,
        ButtonCallActionEnum.ASSIGN,
      );
    }
    return assigned;
  }

  // A game master call got its game master: the same table's call to
  // order, given to someone else less than a minute ago (they are likely
  // not there yet), moves to the game master too.
  private async moveSameTableOrderCalls(
    gmCall: Pick<
      ButtonCall,
      'type' | 'tableName' | 'location' | 'date' | 'assignedTo'
    >,
  ) {
    if (
      gmCall.type !== ButtonCallTypeEnum.GAMEMASTERCALL ||
      !gmCall.tableName ||
      !gmCall.assignedTo
    ) {
      return;
    }
    const gameMaster = String(gmCall.assignedTo);
    const orderCalls = await this.buttonCallModel
      .find({
        location: gmCall.location,
        date: gmCall.date,
        tableName: gmCall.tableName,
        type: ButtonCallTypeEnum.ORDERCALL,
        assignedTo: { $exists: true, $ne: gameMaster },
        declinedBy: { $ne: gameMaster },
        finishHour: { $exists: false },
      })
      .select('assignedTo assignedHour')
      .lean();
    const hour = nowHour();
    for (const orderCall of orderCalls) {
      const assignedFor =
        hourToSeconds(hour) - hourToSeconds(orderCall.assignedHour ?? hour);
      if (assignedFor < 0 || assignedFor >= SAME_TABLE_MOVE_WITHIN_SECONDS) {
        continue;
      }
      const moved = await this.buttonCallModel.findOneAndUpdate(
        {
          _id: orderCall._id,
          assignedTo: orderCall.assignedTo,
          finishHour: { $exists: false },
        },
        {
          $set: { assignedTo: gameMaster, assignedHour: hour },
          $push: {
            assignmentHistory: {
              user: gameMaster,
              action: AssignmentActionEnum.ASSIGNED,
              hour,
            },
          },
        },
        { new: true },
      );
      if (moved) {
        this.websocketGateway.emitButtonCallChanged(
          moved,
          ButtonCallActionEnum.ASSIGN,
        );
        // Whoever had it is free again for waiting calls.
        this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
      }
    }
  }

  // Nobody else could take the call. A downstairs call goes to the upstairs
  // duty if they are free: right away while upstairs is quiet, otherwise
  // once it has waited 2 minutes. So does the bar's call for ready orders
  // going upstairs, right away. Then the middleman, once the call has
  // waited 2 minutes (a service call only downstairs). The usual rules
  // still hold (e.g. knowing the game to explain).
  private async pickLastResort(
    call: CallInfo &
      Pick<ButtonCall, 'type' | 'declinedBy' | 'upstairs'> & {
        createdAt?: Date;
      },
    request: AssignmentRequest,
    hour: string,
  ): Promise<string | undefined> {
    const isServiceCall = isServiceCallType(call.type);
    const downstairs =
      !!call.tableName &&
      !(await this.isUpstairs(call.location, call.date, call.tableName));
    const waitedLong =
      waitedSeconds(call.createdAt) >= LAST_RESORT_AFTER_WAITING_SECONDS;
    const upstairsOrderReady =
      call.type === ButtonCallTypeEnum.ORDERREADYCALL && !!call.upstairs;
    const middlemanTakesIt = waitedLong && (!isServiceCall || downstairs);
    const open = {
      location: call.location,
      date: call.date,
      finishHour: { $exists: false },
    };
    const [duty, middlemen] = await Promise.all([
      downstairs || upstairsOrderReady
        ? this.upstairsDutyModel.findOne(open).select('user').lean()
        : null,
      middlemanTakesIt
        ? this.middlemanModel
            .find({ ...open, ...NOT_AWAY })
            .select('user')
            .lean()
        : [],
    ]);
    // The upstairs duty first, then the middleman.
    const lastResorts: string[] = [];
    if (
      duty &&
      (upstairsOrderReady ||
        waitedLong ||
        (await this.countUpstairsTables(call.location, call.date)) <=
          DUTY_HELPS_DOWNSTAIRS_UP_TO)
    ) {
      lastResorts.push(String(duty.user));
    }
    lastResorts.push(...middlemen.map((m) => String(m.user)));
    if (lastResorts.length === 0) return undefined;
    const candidates = await this.findCandidates(
      call.location,
      call.date,
      hour,
      call.declinedBy ?? [],
      call.type as ButtonCallTypeEnum,
      call.tableName,
      call.gmCallReason,
      { lastResort: true },
    );
    for (const userId of lastResorts) {
      const picked = pickAssignee(
        candidates.filter((c) => c.userId === userId),
        request,
      );
      if (picked) return picked;
    }
    return undefined;
  }

  // Whoever is on the upstairs duty now. The middleman never gets the duty;
  // the duty takes the middleman role only when nobody else is free (see
  // dutyStandIn), and never on their fixed duty day (see findFixedDutyIds).
  private async findUpstairsDutyUserId(location: number, date: string) {
    const duty = await this.upstairsDutyModel
      .findOne({ location, date, finishHour: { $exists: false } })
      .select('user')
      .lean();
    return duty ? String(duty.user) : undefined;
  }

  // Those of the given users whose fixed upstairs duty day it is. The system
  // never makes them the middleman that day, not even as a stand-in when
  // nobody else is free: the middle may stay empty for a while.
  private async findFixedDutyIds(userIds: string[], date: string) {
    const users = await this.userModel
      .find({
        _id: { $in: [...new Set(userIds)] },
        'upstairsDutyWeekdays.0': { $exists: true },
      })
      .select('_id upstairsDutyWeekdays')
      .lean();
    return new Set(
      users
        .filter((u) => isFixedUpstairsDutyDay(u.upstairsDutyWeekdays, date))
        .map((u) => u._id as string),
    );
  }

  // Upstairs tables open now, an event table counting its tables.
  private async countUpstairsTables(location: number, date: string) {
    const tables = await this.tableModel
      .find({
        location,
        date,
        finishHour: { $exists: false },
        type: { $nin: [TableTypes.TAKEOUT, TableTypes.ONLINE] },
      })
      .select('name type tables')
      .lean();
    return tables.reduce((n, t) => n + upstairsTableCount(t), 0);
  }

  // An explanation or a question about a game only the middleman knows:
  // the middleman goes when a free game master (not the upstairs duty) can
  // stand in for them. Someone else in the cafe who knows the game, even
  // busy, is waited for.
  private async findMiddlemanStandIn(
    call: CallInfo,
    request: AssignmentRequest,
    candidates: AssignmentCandidate[],
  ) {
    const { game, reason } = request;
    if (
      game === undefined ||
      (reason !== GmCallReasonEnum.EXPLANATION &&
        reason !== GmCallReasonEnum.QUESTION)
    ) {
      return undefined;
    }
    const middleman = await this.middlemanModel
      .findOne({
        location: call.location,
        date: call.date,
        finishHour: { $exists: false },
        // A stand-in doesn't hand over again.
        coveringFor: { $exists: false },
        ...NOT_AWAY,
      })
      .lean();
    const middlemanId = middleman && String(middleman.user);
    if (!middleman || (call.declinedBy ?? []).includes(middlemanId)) {
      return undefined;
    }
    const [dutyId, fixedDuty] = await Promise.all([
      this.findUpstairsDutyUserId(call.location, call.date),
      this.findFixedDutyIds(
        candidates.map((c) => c.userId),
        call.date,
      ),
    ]);
    const standIns = candidates.filter(
      (c) =>
        (c.role === RoleEnum.GAMEMASTER || c.role === RoleEnum.GAMEMANAGER) &&
        c.userId !== dutyId &&
        !fixedDuty.has(c.userId),
    );
    if (standIns.length === 0) {
      return undefined;
    }
    const [knows, othersKnow] = await Promise.all([
      this.userModel.exists({ _id: middlemanId, 'userGames.game': game }),
      this.someoneElseKnows(call, game, middlemanId),
    ]);
    if (!knows || othersKnow) {
      return undefined;
    }
    return { middleman, user: best(standIns).userId };
  }

  // Anyone else in the cafe who takes game master calls and knows the game,
  // busy or not.
  private async someoneElseKnows(
    call: CallInfo,
    game: number,
    middlemanId: string,
  ) {
    const knowers = await this.findCallTakersInCafe(call.location, call.date, {
      excluded: [middlemanId, ...(call.declinedBy ?? [])],
      game,
    });
    return knowers.length > 0;
  }

  // The games the assistant at the table may recommend: those someone in the
  // cafe who takes game master calls knows, busy or not.
  async findGamesKnownInCafe(location: number): Promise<Set<number>> {
    const gameMasters = await this.findCallTakersInCafe(location, today());
    return new Set(
      gameMasters.flatMap((user) =>
        (user.userGames ?? []).map((ug) => Number(ug.game)),
      ),
    );
  }

  // Everyone in the cafe who takes game master calls, busy or not: no service
  // staff, and nobody outside operation but a game manager.
  private async findCallTakersInCafe(
    location: number,
    date: string,
    { excluded = [], game }: { excluded?: string[]; game?: number } = {},
  ) {
    const [checkInByUser, { slots }] = await Promise.all([
      this.findCheckInByUser(location, date),
      this.findShiftSlots(location, date),
    ]);
    const serviceStaff = new Set(findServiceStaff(slots));
    const outsideOperation = new Set(findOutsideOperationStaff(slots));
    const users = await this.userModel
      .find({
        _id: {
          $in: [...checkInByUser.keys()].filter(
            (id) => !serviceStaff.has(id) && !excluded.includes(id),
          ),
        },
        active: true,
        ...gameMasterCallRoleFilter(date),
        ...(game !== undefined && { 'userGames.game': game }),
      })
      .select('_id role userGames')
      .lean();
    return users.filter(
      (user) =>
        !outsideOperation.has(user._id as string) ||
        takesCallsOutsideOperation(Number(user.role), false),
    );
  }

  // The middleman leaves for the call; the stand-in becomes middleman.
  private async startStandIn(
    middleman: MiddlemanRecord,
    standInId: string,
    call: Pick<ButtonCall, '_id' | 'game'>,
  ) {
    const hour = cafeHour(false);
    await this.middlemanModel.updateOne(
      { _id: middleman._id, finishHour: { $exists: false } },
      { $set: { finishHour: hour } },
    );
    await this.middlemanModel.create({
      user: standInId,
      location: middleman.location,
      date: middleman.date,
      startHour: hour,
      coveringFor: String(middleman.user),
      coveringCall: call._id,
      coveringGame: call.game,
    });
    this.websocketGateway.emitMiddlemanChanged();
  }

  // A middleman who goes to a call leaves the role free until someone
  // stands in (see fillFreeMiddlemanRoles).
  private async leaveMiddlemanRole(
    userId: string,
    call: Pick<ButtonCall, '_id' | 'location' | 'date'>,
  ) {
    const left = await this.middlemanModel.updateOne(
      {
        user: userId,
        location: call.location,
        date: call.date,
        finishHour: { $exists: false },
        ...NOT_AWAY,
      },
      { $set: { awayOnCall: call._id } },
    );
    if (left.modifiedCount > 0) {
      this.websocketGateway.emitMiddlemanChanged();
      // Someone free may stand in right away.
      this.handleStaffAvailabilityChanged();
    }
  }

  // A middleman who becomes busy (a break, recommending a game, taking a
  // payment, ...) keeps the role but is away until the busy state ends, like
  // a middleman away on a call.
  private async markBusyMiddlemenAway(date: string) {
    const records = await this.middlemanModel
      .find({ date, finishHour: { $exists: false }, ...NOT_AWAY })
      .select('user')
      .lean();
    for (const record of records) {
      const busy = await this.breakModel
        .findOne({
          user: String(record.user),
          date,
          finishHour: { $exists: false },
        })
        .select('_id')
        .lean();
      if (!busy) continue;
      const marked = await this.middlemanModel.updateOne(
        { _id: record._id, finishHour: { $exists: false }, ...NOT_AWAY },
        { $set: { awayOnBreak: busy._id } },
      );
      if (marked.modifiedCount > 0) {
        this.websocketGateway.emitMiddlemanChanged();
      }
    }
  }

  // The first game master left free once the waiting calls are assigned
  // stands in for a middleman away on a call or busy; the one who waited
  // longest when several are. The upstairs duty only when nobody else is.
  private async fillFreeMiddlemanRoles(date: string) {
    const away = await this.middlemanModel
      .find({
        date,
        finishHour: { $exists: false },
        ...AWAY,
      })
      .lean();
    for (const record of away) {
      const location = Number(record.location);
      const middlemanId = String(record.coveringFor ?? record.user);
      const duty = await this.upstairsDutyModel
        .findOne({ location, date, finishHour: { $exists: false } })
        .select('user')
        .lean();
      const found = await this.findCandidates(location, date, nowHour(), []);
      const fixedDuty = await this.findFixedDutyIds(
        found.map((c) => c.userId),
        date,
      );
      const candidates = found.filter(
        (c) =>
          (c.role === RoleEnum.GAMEMASTER || c.role === RoleEnum.GAMEMANAGER) &&
          c.userId !== middlemanId &&
          c.userId !== String(record.user) &&
          !fixedDuty.has(c.userId),
      );
      const free = candidates.filter(
        (c) => !duty || c.userId !== String(duty.user),
      );
      const fromDuty =
        free.length === 0 ? this.dutyStandIn(duty, candidates) : undefined;
      if (free.length === 0 && !fromDuty) continue;
      const hour = cafeHour(false);
      const ended = await this.middlemanModel.updateOne(
        { _id: record._id, finishHour: { $exists: false } },
        { $set: { finishHour: hour } },
      );
      if (ended.modifiedCount === 0) continue;
      await this.middlemanModel.create({
        user: fromDuty ?? best(free).userId,
        location,
        date,
        startHour: hour,
        coveringFor: middlemanId,
        coveringCall: record.awayOnCall,
      });
      if (fromDuty) await this.endDutyForMiddleman(duty!, hour);
      this.websocketGateway.emitMiddlemanChanged();
    }
  }

  // On a call, explaining a game, on a break, or just closed a call (the
  // explanation may be about to start).
  private async isBusyWithCalls(userId: string, date: string) {
    const [openCall, explaining, lastClosed, onBreak] = await Promise.all([
      this.buttonCallModel.exists({
        date,
        type: { $in: ASSIGNED_CALL_TYPES },
        assignedTo: userId,
        finishHour: { $exists: false },
      }),
      this.gameplayTimeModel.exists({
        user: userId,
        date,
        finishHour: { $exists: false },
      }),
      this.buttonCallModel
        .findOne({
          date,
          type: { $in: ASSIGNED_CALL_TYPES },
          assignedTo: userId,
          finishHour: { $exists: true },
        })
        .sort({ updatedAt: -1 })
        .select('finishHour')
        .lean(),
      this.breakModel.exists({
        user: userId,
        date,
        finishHour: { $exists: false },
      }),
    ]);
    const justClosed =
      !!lastClosed?.finishHour &&
      cafeDaySeconds(nowHour()) - cafeDaySeconds(lastClosed.finishHour) <
        HAND_BACK_AFTER_SECONDS;
    return !!openCall || !!explaining || justClosed || !!onBreak;
  }

  // The middleman is back when they're done with calls and explanations:
  // they take the role back (from the stand-in, if there is one). A
  // middleman who left the cafe leaves the role to the stand-in, who
  // becomes the day's middleman; with nobody standing in, the role ends.
  // A stand-in for a middleman who hasn't come in yet keeps standing in,
  // unless the day's plan has changed to someone else.
  private async handBackMiddlemen(date: string) {
    const records = await this.middlemanModel
      .find({
        date,
        finishHour: { $exists: false },
        $or: [{ coveringFor: { $exists: true } }, ...AWAY.$or],
      })
      .lean();
    for (const record of records) {
      const isStandIn = !!record.coveringFor;
      const middlemanId = String(record.coveringFor ?? record.user);
      const location = Number(record.location);
      const visit = { user: middlemanId, date, location };
      const [inCafe, cameIn, plan] = await Promise.all([
        this.visitModel.exists({ ...visit, finishHour: { $exists: false } }),
        this.visitModel.exists(visit),
        this.middlemanPlanModel.findOne({ location, date }).lean(),
      ]);
      if (isStandIn && plan && String(plan.user) !== middlemanId) {
        await this.middlemanModel.updateOne(
          { _id: record._id, finishHour: { $exists: false } },
          { $set: { finishHour: cafeHour(false) } },
        );
        this.websocketGateway.emitMiddlemanChanged();
        continue;
      }
      if (!inCafe) {
        if (isStandIn && !cameIn) continue;
        await this.middlemanModel.updateOne(
          { _id: record._id },
          isStandIn
            ? {
                $unset: {
                  coveringFor: '',
                  coveringCall: '',
                  coveringGame: '',
                },
              }
            : { $set: { finishHour: cafeHour(false) } },
        );
        if (isStandIn) {
          await setMiddlemanPlan(this.middlemanPlanModel, {
            location,
            date,
            user: String(record.user),
            source: MiddlemanPlanSource.TAKEOVER,
          });
        }
        this.websocketGateway.emitMiddlemanChanged();
        continue;
      }
      // A stand-in also keeps standing in while the middleman is on the
      // upstairs duty.
      const keepsStandingIn =
        (await this.isBusyWithCalls(middlemanId, date)) ||
        (isStandIn &&
          ((await this.findRestingMiddlemen(location, date)).has(middlemanId) ||
            (await this.findUpstairsDutyUserId(location, date)) ===
              middlemanId));
      if (keepsStandingIn) {
        // A stand-in back from a call or a busy state is there again.
        if (
          isStandIn &&
          isAway(record) &&
          !(await this.isBusyWithCalls(String(record.user), date))
        ) {
          await this.middlemanModel.updateOne(
            { _id: record._id, finishHour: { $exists: false } },
            { $unset: { awayOnCall: '', awayOnBreak: '' } },
          );
          this.websocketGateway.emitMiddlemanChanged();
        }
        continue;
      }
      if (!isStandIn) {
        await this.middlemanModel.updateOne(
          { _id: record._id, finishHour: { $exists: false } },
          { $unset: { awayOnCall: '', awayOnBreak: '' } },
        );
        this.websocketGateway.emitMiddlemanChanged();
        continue;
      }
      const hour = cafeHour(false);
      const ended = await this.middlemanModel.updateOne(
        { _id: record._id, finishHour: { $exists: false } },
        { $set: { finishHour: hour } },
      );
      if (ended.modifiedCount === 0) continue;
      await this.middlemanModel.create({
        user: middlemanId,
        location,
        date,
        startHour: hour,
      });
      this.websocketGateway.emitMiddlemanChanged();
    }
  }

  // Game masters and game managers in the cafe who take game master calls
  // today: not service staff, not outside operation.
  private async findGameMastersInCafe(location: number, date: string) {
    const [checkInByUser, { slots }] = await Promise.all([
      this.findCheckInByUser(location, date),
      this.findShiftSlots(location, date),
    ]);
    const excluded = new Set([
      ...findServiceStaff(slots),
      ...findOutsideOperationStaff(slots),
    ]);
    const users = await this.userModel
      .find({
        _id: {
          $in: [...checkInByUser.keys()].filter((id) => !excluded.has(id)),
        },
        active: true,
        role: { $in: [RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER] },
      })
      .select('_id')
      .lean();
    return users.map((u) => u._id as string);
  }

  // The middleman role ends where fewer than two game masters are left in
  // the cafe; it starts again once there are two (startPlannedMiddlemen).
  private async endMiddlemenWithoutGameMasters(date: string) {
    const locations: number[] = await this.middlemanModel.distinct('location', {
      date,
      finishHour: { $exists: false },
    });
    for (const location of locations) {
      const gameMasters = await this.findGameMastersInCafe(
        Number(location),
        date,
      );
      if (gameMasters.length >= MIDDLEMAN_MIN_GAME_MASTERS) continue;
      await this.middlemanModel.updateMany(
        { location, date, finishHour: { $exists: false } },
        { $set: { finishHour: cafeHour(false) } },
      );
      this.websocketGateway.emitMiddlemanChanged();
    }
  }

  // Plans the day's middleman of every location with shifts.
  @Cron('0 5 6 * * *', { timeZone: 'Europe/Istanbul' })
  async planMiddlemen() {
    const date = today();
    try {
      const locations: number[] = await this.shiftModel.distinct('location', {
        day: date,
      });
      for (const location of locations) {
        await this.ensureMiddlemanPlan(Number(location), date, []);
      }
    } catch (error) {
      this.logger.error('Failed to plan the middlemen', error);
    }
  }

  // The day's middleman: the planned one while they're still working
  // today, else a new pick among the game masters in the cafe or working
  // between 14:00 and 22:00 who haven't left.
  private async ensureMiddlemanPlan(
    location: number,
    date: string,
    gameMastersInCafe: string[],
  ): Promise<string | undefined> {
    const [plan, { slots, locationShifts }, leftIds] = await Promise.all([
      this.middlemanPlanModel.findOne({ location, date }).lean(),
      this.findShiftSlots(location, date),
      this.findLeftUserIds(location, date),
    ]);
    const scheduled = findMiddlemanHoursStaff(slots, locationShifts);
    // Not someone on their fixed upstairs duty day: they never take the
    // middleman role that day (a plan set by hand stays).
    const fixedDuty = await this.findFixedDutyIds(
      [...gameMastersInCafe, ...scheduled],
      date,
    );
    const working = (id: string) =>
      !leftIds.has(id) &&
      (gameMastersInCafe.includes(id) || scheduled.includes(id));
    if (
      plan &&
      working(String(plan.user)) &&
      (plan.source !== MiddlemanPlanSource.AUTO ||
        !fixedDuty.has(String(plan.user)))
    )
      return String(plan.user);

    const pool = await this.userModel
      .find({
        _id: { $in: [...new Set([...gameMastersInCafe, ...scheduled])] },
        active: true,
        role: { $in: [RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER] },
      })
      .select('_id userGames.game')
      .lean();
    const candidates = pool
      .map((u) => u._id as string)
      .filter((id) => working(id) && !fixedDuty.has(id));
    const knownGames = new Map(
      pool.map((u) => [u._id as string, u.userGames?.length ?? 0]),
    );
    const picked = pickPlannedMiddleman(
      candidates,
      await this.findRecentMiddlemanShares(date),
      knownGames,
    );
    if (!picked) return undefined;
    await setMiddlemanPlan(this.middlemanPlanModel, {
      location,
      date,
      user: picked,
      source: MiddlemanPlanSource.AUTO,
    });
    return picked;
  }

  // People who were in the cafe today and have left.
  private async findLeftUserIds(location: number, date: string) {
    const visits = await this.visitModel
      .find({ location, date })
      .select('user finishHour')
      .lean();
    const inCafe = new Set(
      visits.filter((v) => !v.finishHour).map((v) => String(v.user)),
    );
    return new Set(
      visits.map((v) => String(v.user)).filter((id) => !inCafe.has(id)),
    );
  }

  // Middleman time and time worked in the middleman hours over the last
  // days before today.
  private async findRecentMiddlemanShares(date: string) {
    const day = new Date(`${date}T00:00:00`);
    return findMiddlemanShares(
      {
        middleman: this.middlemanModel,
        shift: this.shiftModel,
        location: this.locationModel,
        buttonCall: this.buttonCallModel,
        break: this.breakModel,
        gameplayTime: this.gameplayTimeModel,
      },
      format(subDays(day, MIDDLEMAN_SHARE_DAYS), 'yyyy-MM-dd'),
      format(subDays(day, 1), 'yyyy-MM-dd'),
    );
  }

  // From 14:00, with no middleman and at least two game masters in the
  // cafe: the day's middleman takes the role if they're free and not on the
  // upstairs duty, else the first one left free (not the upstairs duty)
  // stands in for them.
  private async startPlannedMiddlemen(date: string) {
    if (!isMiddlemanHours(cafeHour(false))) return;
    const locations: number[] = await this.shiftModel.distinct('location', {
      day: date,
    });
    for (const location of locations) {
      await this.startPlannedMiddleman(Number(location), date);
    }
  }

  // People whose middleman role was ended by hand in the last 10 minutes.
  private async findRestingMiddlemen(location: number, date: string) {
    const ended = await this.middlemanModel
      .find({ location, date, endedManually: true })
      .select('user finishHour')
      .lean();
    const hour = cafeHour(false);
    return new Set(
      ended
        .filter(
          (r) => r.finishHour && isRestingAfterMiddleman(r.finishHour, hour),
        )
        .map((r) => String(r.user)),
    );
  }

  private async startPlannedMiddleman(location: number, date: string) {
    const open = await this.middlemanModel.exists({
      location,
      date,
      finishHour: { $exists: false },
    });
    if (open) return;
    const gameMasters = await this.findGameMastersInCafe(location, date);
    if (gameMasters.length < MIDDLEMAN_MIN_GAME_MASTERS) return;
    const planned = await this.ensureMiddlemanPlan(location, date, gameMasters);
    if (!planned) return;
    const [candidates, duty, resting] = await Promise.all([
      this.findCandidates(location, date, nowHour(), []),
      this.upstairsDutyModel
        .findOne({ location, date, finishHour: { $exists: false } })
        .select('user')
        .lean(),
      this.findRestingMiddlemen(location, date),
    ]);
    const fixedDuty = await this.findFixedDutyIds(
      candidates.map((c) => c.userId),
      date,
    );
    // Someone on their fixed upstairs duty day only when planned by hand.
    const free = candidates.filter(
      (c) =>
        !resting.has(c.userId) &&
        (c.userId === planned || !fixedDuty.has(c.userId)),
    );
    const hour = cafeHour(false);
    const plannedIsFree =
      free.some((c) => c.userId === planned) &&
      (!duty || String(duty.user) !== planned) &&
      !(await this.isBusyWithCalls(planned, date));
    if (plannedIsFree) {
      await this.middlemanModel.create({
        user: planned,
        location,
        date,
        startHour: hour,
      });
      this.websocketGateway.emitMiddlemanChanged();
      return;
    }
    const standIns = free.filter(
      (c) =>
        gameMasters.includes(c.userId) &&
        c.userId !== planned &&
        (!duty || c.userId !== String(duty.user)),
    );
    if (standIns.length > 0) {
      await this.middlemanModel.create({
        user: best(standIns).userId,
        location,
        date,
        startHour: hour,
        coveringFor: planned,
      });
      this.websocketGateway.emitMiddlemanChanged();
      return;
    }
    // Nobody else is free: the upstairs duty takes the middle, as the day's
    // middleman if they are the planned one.
    const fromDuty =
      duty &&
      gameMasters.includes(String(duty.user)) &&
      !(await this.isBusyWithCalls(String(duty.user), date))
        ? this.dutyStandIn(duty, free)
        : undefined;
    if (!fromDuty) return;
    await this.middlemanModel.create({
      user: fromDuty,
      location,
      date,
      startHour: hour,
      ...(fromDuty !== planned && { coveringFor: planned }),
    });
    await this.endDutyForMiddleman(duty!, hour);
    this.websocketGateway.emitMiddlemanChanged();
  }

  // The upstairs duty, when free, may take the middle so that it isn't left
  // empty.
  private dutyStandIn(
    duty: { user: unknown } | null,
    free: AssignmentCandidate[],
  ) {
    const dutyId = duty ? String(duty.user) : undefined;
    return dutyId && free.some((c) => c.userId === dutyId) ? dutyId : undefined;
  }

  // The middle comes first: the upstairs duty who takes it leaves the duty,
  // which starts again with the next one left free (see updateUpstairsDuty).
  private async endDutyForMiddleman(duty: { _id?: unknown }, hour: string) {
    await this.upstairsDutyModel.updateOne(
      { _id: duty._id, finishHour: { $exists: false } },
      { $set: { finishHour: hour } },
    );
    this.websocketGateway.emitUpstairsDutyChanged();
  }

  // Starts or ends the upstairs duty of each location with people in the
  // cafe, by the number of open upstairs tables and game masters.
  private async updateUpstairsDuties(date: string) {
    const locations: number[] = await this.visitModel.distinct('location', {
      date,
      finishHour: { $exists: false },
    });
    for (const location of locations) {
      await this.updateUpstairsDuty(Number(location), date);
    }
  }

  private async updateUpstairsDuty(location: number, date: string) {
    const [duty, upstairsTables, checkInByUser, { slots }, middlemen] =
      await Promise.all([
        this.upstairsDutyModel
          .findOne({ location, date, finishHour: { $exists: false } })
          .lean(),
        this.countUpstairsTables(location, date),
        this.findCheckInByUser(location, date),
        this.findShiftSlots(location, date),
        this.findMiddlemanIds(date),
      ]);
    const serviceStaff = new Set(findServiceStaff(slots));
    const outsideOperation = new Set(findOutsideOperationStaff(slots));
    const gameMasters = await this.userModel
      .find({
        _id: {
          $in: [...checkInByUser.keys()].filter(
            (id) =>
              !serviceStaff.has(id) &&
              !outsideOperation.has(id) &&
              !middlemen.includes(id),
          ),
        },
        active: true,
        role: { $in: [RoleEnum.GAMEMASTER, RoleEnum.GAMEMANAGER] },
      })
      .select('_id upstairsDutyWeekdays')
      .lean();
    const gameMasterIds = gameMasters.map((u) => u._id as string);

    // Someone whose fixed upstairs duty day it is takes the duty as soon as
    // they're in the cafe and keeps it while they're there (the first to
    // check in if there are several).
    const fixed = gameMasters
      .filter((u) => isFixedUpstairsDutyDay(u.upstairsDutyWeekdays, date))
      .map((u) => u._id as string)
      .sort(
        (a, b) =>
          cafeDaySeconds(checkInByUser.get(a) ?? '23:59') -
          cafeDaySeconds(checkInByUser.get(b) ?? '23:59'),
      )[0];
    if (fixed) {
      if (duty && String(duty.user) === fixed) return;
      if (duty) {
        const ended = await this.upstairsDutyModel.updateOne(
          { _id: duty._id, finishHour: { $exists: false } },
          { $set: { finishHour: cafeHour(false) } },
        );
        if (ended.modifiedCount === 0) return;
      }
      await this.upstairsDutyModel.create({
        user: fixed,
        location,
        date,
        startHour: cafeHour(false),
      });
      this.websocketGateway.emitUpstairsDutyChanged();
      this.handleStaffAvailabilityChanged();
      return;
    }

    const dutyGone = !!duty && !gameMasterIds.includes(String(duty.user));
    const change = upstairsDutyChange({
      upstairsTables,
      gameMasters: gameMasterIds.length,
      hasDuty: !!duty && !dutyGone,
    });

    if (duty && (dutyGone || change === 'end')) {
      await this.upstairsDutyModel.updateOne(
        { _id: duty._id, finishHour: { $exists: false } },
        { $set: { finishHour: cafeHour(false) } },
      );
      this.websocketGateway.emitUpstairsDutyChanged();
      this.handleStaffAvailabilityChanged();
      return;
    }
    // The game specialist keeps a duty they took themselves; one the
    // system gave them (nobody else was free) goes to someone else as soon
    // as anyone is free.
    const dutyIsSpecialist =
      !!duty &&
      (await this.findGameSpecialistIds(location, date)).has(String(duty.user));
    if (dutyIsSpecialist && duty.takenOver) return;
    const rotate =
      !!duty &&
      (dutyIsSpecialist ||
        cafeDaySeconds(nowHour()) - cafeDaySeconds(duty.startHour) >=
          UPSTAIRS_DUTY_ROTATE_SECONDS);
    if (change !== 'start' && !rotate) return;
    // The free game master who has waited longest; on a rotation someone
    // else than the one on duty, who stays on duty while nobody is free.
    // Not anyone exempt from the upstairs duty. Not the game specialist
    // either while someone else is free (they can still take it
    // themselves): only when starting the duty and nobody else is free.
    const exempt = new Set(
      (
        await this.userModel
          .find({ _id: { $in: gameMasterIds }, noUpstairsDuty: true })
          .select('_id')
          .lean()
      ).map((u) => u._id as string),
    );
    const free = (
      await this.findCandidates(location, date, nowHour(), [])
    ).filter(
      (c) =>
        gameMasterIds.includes(c.userId) &&
        !exempt.has(c.userId) &&
        (!duty || c.userId !== String(duty.user)),
    );
    const pick = sparingSpecialists(free);
    if (pick.length === 0 || (duty && pick[0].isGameSpecialist)) return;
    if (duty) {
      const ended = await this.upstairsDutyModel.updateOne(
        { _id: duty._id, finishHour: { $exists: false } },
        { $set: { finishHour: cafeHour(false) } },
      );
      if (ended.modifiedCount === 0) return;
    }
    await this.upstairsDutyModel.create({
      user: best(pick).userId,
      location,
      date,
      startHour: cafeHour(false),
    });
    this.websocketGateway.emitUpstairsDutyChanged();
  }

  // Someone who starts explaining a game can't go to another table: calls
  // assigned to them for other tables go back to be assigned again (they
  // may come back to them later). A call they took over themselves stays.
  private async releaseCallsOfExplainers(date: string) {
    const explaining = await this.gameplayTimeModel
      .find({ date, finishHour: { $exists: false } })
      .select('user table gameplay')
      .lean();
    if (explaining.length === 0) return;
    const calls = await this.buttonCallModel
      .find({
        date,
        type: { $in: ASSIGNED_CALL_TYPES },
        finishHour: { $exists: false },
        assignedTo: { $in: explaining.map((e) => String(e.user)) },
      })
      .select('assignedTo tableName assignmentHistory')
      .lean();
    for (const call of calls) {
      const last = call.assignmentHistory?.[call.assignmentHistory.length - 1];
      if (last?.action === AssignmentActionEnum.CLAIMED) continue;
      const explanation = explaining.find(
        (e) => String(e.user) === call.assignedTo,
      );
      const table =
        explanation?.table !== undefined &&
        (await this.tableModel
          .findById(explanation.table)
          .select('name tables type')
          .lean());
      // At an activity table they explain at one of its tables: calls from
      // the group's other tables are someone else's.
      const activityTableName =
        !!table &&
        table.type === TableTypes.ACTIVITY &&
        explanation?.gameplay !== undefined
          ? (
              await this.gameplayModel
                .findById(explanation.gameplay)
                .select('activityTableName')
                .lean()
            )?.activityTableName
          : undefined;
      const sameTable =
        !!table &&
        !!call.tableName &&
        (activityTableName
          ? activityTableName === call.tableName
          : table.name === call.tableName ||
            (table.tables ?? []).includes(call.tableName));
      if (sameTable) continue;
      const released = await this.buttonCallModel.findOneAndUpdate(
        {
          _id: call._id,
          assignedTo: call.assignedTo,
          finishHour: { $exists: false },
        },
        {
          $unset: { assignedTo: '', assignedHour: '' },
          $push: {
            assignmentHistory: {
              user: call.assignedTo,
              action: AssignmentActionEnum.DECLINED,
              hour: nowHour(),
              reason: DeclineReasonEnum.STARTED_EXPLAINING,
            },
          },
        },
        { new: true },
      );
      if (released) {
        this.websocketGateway.emitButtonCallChanged(
          released,
          ButtonCallActionEnum.ASSIGN,
        );
      }
    }
  }

  // The day's game specialists among the game masters in the cafe now.
  private async findGameSpecialistIds(location: number, date: string) {
    const [checkInByUser, { slots }] = await Promise.all([
      this.findCheckInByUser(location, date),
      this.findShiftSlots(location, date),
    ]);
    const users = await this.userModel
      .find({
        _id: { $in: [...checkInByUser.keys()] },
        active: true,
        ...gameMasterCallRoleFilter(date),
      })
      .select('_id userGames')
      .lean();
    return gameSpecialistsAmong(
      users,
      new Set(findServiceStaff(slots)),
      new Set(findOutsideOperationStaff(slots)),
    );
  }

  // Someone takes the upstairs duty over from whoever has it now. Only a
  // game master (or the game manager) in the cafe who isn't the middleman.
  async takeUpstairsDuty(user: User, location: number) {
    const userId = String(user._id);
    const role = Number(
      (user.role as unknown as { _id?: number })?._id ?? user.role,
    );
    if (role !== RoleEnum.GAMEMASTER && role !== RoleEnum.GAMEMANAGER) {
      throw new BadRequestException('Only game masters take upstairs duty');
    }
    const date = cafeToday();
    const [duty, inCafe, middlemen] = await Promise.all([
      this.upstairsDutyModel
        .findOne({ location, date, finishHour: { $exists: false } })
        .lean(),
      this.visitModel.exists({
        user: userId,
        location,
        date,
        finishHour: { $exists: false },
      }),
      this.findMiddlemanIds(date),
    ]);
    if (!duty) {
      throw new BadRequestException('There is no upstairs duty right now');
    }
    if (String(duty.user) === userId) return duty;
    if (!inCafe) {
      throw new BadRequestException('Check in to the cafe first');
    }
    if (middlemen.includes(userId)) {
      throw new BadRequestException('The middleman cannot take upstairs duty');
    }
    const hour = cafeHour(false);
    const ended = await this.upstairsDutyModel.updateOne(
      { _id: duty._id, finishHour: { $exists: false } },
      { $set: { finishHour: hour } },
    );
    if (ended.modifiedCount === 0) {
      throw new BadRequestException('The upstairs duty just changed');
    }
    const taken = await this.upstairsDutyModel.create({
      user: userId,
      location,
      date,
      startHour: hour,
      takenOver: true,
    });
    this.websocketGateway.emitUpstairsDutyChanged();
    this.handleStaffAvailabilityChanged();
    return taken;
  }

  async decline(
    user: User,
    callId: number,
    dto: DeclineButtonCallDto,
  ): Promise<ButtonCall> {
    const call = await this.findOpenCall(callId);
    if (call.assignedTo !== user._id) {
      throw new BadRequestException('This call is not assigned to you');
    }
    // "Which game does the table need help with?": the game the game master
    // names (the call's game shown first, but they may correct it), else the
    // call's game.
    const unknownGame =
      dto.reason === DeclineReasonEnum.DOESNT_KNOW_GAME
        ? dto.game ?? call.game
        : undefined;
    if (dto.reason === DeclineReasonEnum.DOESNT_KNOW_GAME && !unknownGame) {
      throw new BadRequestException(
        'Select the game the table needs help with',
      );
    }
    // Declining to go on a break: the same check as the Busy button, before
    // the call is let go, so the panel can ask and retry.
    if (
      BUSY_STATE_FOR_DECLINE[dto.reason] === BreakTypeEnum.BREAK &&
      !dto.breakWarningConfirmed
    ) {
      const date = today();
      const alreadyBusy = await this.breakModel.exists({
        user: user._id,
        date,
        finishHour: { $exists: false },
      });
      const shortage =
        !alreadyBusy &&
        (await findBreakShortage(
          {
            shiftModel: this.shiftModel,
            breakModel: this.breakModel,
            visitModel: this.visitModel,
            findUsers: async (ids) =>
              this.userModel
                .find({ _id: { $in: ids } })
                .select('name role')
                .lean(),
          },
          user._id,
          call.location,
          date,
        ));
      if (shortage) {
        throw breakWarningRequired(shortage);
      }
    }
    const declined = await this.buttonCallModel.findOneAndUpdate(
      { _id: callId, assignedTo: user._id, finishHour: { $exists: false } },
      {
        $unset: { assignedTo: '', assignedHour: '' },
        // Busy with something else (taking a payment, ...): they're out of
        // assignment while busy, and the call may come back to them when
        // they're done if nobody took it meanwhile. Otherwise (they don't
        // know the game) it never comes back to them.
        ...(!BUSY_STATE_FOR_DECLINE[dto.reason] && {
          $addToSet: { declinedBy: user._id },
        }),
        // The call now names the (corrected) game, so it goes to someone
        // who knows it.
        ...(unknownGame &&
          unknownGame !== call.game && { $set: { game: unknownGame } }),
        $push: {
          assignmentHistory: {
            user: user._id,
            action: AssignmentActionEnum.DECLINED,
            hour: nowHour(),
            reason: dto.reason,
            ...(dto.reason === DeclineReasonEnum.OTHER && {
              note: dto.note?.trim(),
            }),
            ...(unknownGame && { game: unknownGame }),
          },
        },
      },
      { new: true },
    );
    if (!declined) {
      throw new NotFoundException('Call not found');
    }
    await this.enterBusyState(user, declined, dto);
    const reassigned = await this.assign(callId);
    if (reassigned) {
      return reassigned;
    }
    const result = (await this.flagIfNoExplainerLeft(declined)) ?? declined;
    this.websocketGateway.emitButtonCallChanged(
      result,
      ButtonCallActionEnum.ASSIGN,
    );
    return result;
  }

  // "I'm taking a payment" etc.: the person is busy with that until they end
  // it, like a break. Nothing happens if they're already busy or on a break.
  private async enterBusyState(
    user: User,
    call: ButtonCall,
    dto: DeclineButtonCallDto,
  ) {
    const type = BUSY_STATE_FOR_DECLINE[dto.reason];
    if (!type) {
      return;
    }
    const date = today();
    const breakRecord = {
      user: user._id,
      location: call.location,
      date,
      startHour: cafeHour(false),
      type,
      ...(type === BreakTypeEnum.OTHER && { note: dto.note?.trim() }),
    };
    // Same lock as BreakService.create, so a busy state from a decline and
    // one from the busy button can't both be opened.
    const created = await withKeyedLock(
      breakStartLockKey(user._id),
      async () => {
        const alreadyBusy = await this.breakModel.exists({
          user: user._id,
          date,
          finishHour: { $exists: false },
        });
        if (alreadyBusy) {
          return false;
        }
        await this.breakModel.create(breakRecord);
        return true;
      },
    );
    if (!created) {
      return;
    }
    this.websocketGateway.emitBreakChanged();
    // Activity log and the concurrent break warning, as for any break.
    const event: BusyStateStartedEvent = {
      breakRecord,
      breakWarningConfirmed: dto.breakWarningConfirmed,
    };
    this.eventEmitter.emit(BUSY_STATE_STARTED_ON_DECLINE, event);
  }

  // An explanation call stays in line for someone who knows the game. When
  // everyone who knows it (in the cafe or arriving later today) has declined,
  // flag the call so the table can pick another game.
  private async flagIfNoExplainerLeft(call: ButtonCall) {
    const needsKnower =
      call.gmCallReason === GmCallReasonEnum.EXPLANATION ||
      call.gmCallReason === GmCallReasonEnum.QUESTION;
    if (!needsKnower || !call.game) {
      return null;
    }
    const { status } = await this.getGameAvailability(
      call.location,
      call.game,
      call.declinedBy ?? [],
    );
    if (status !== GameAvailabilityStatus.UNAVAILABLE) {
      return null;
    }
    return this.buttonCallModel.findOneAndUpdate(
      { _id: call._id, finishHour: { $exists: false } },
      { $set: { explainerUnavailable: true } },
      { new: true },
    );
  }

  // The table picked another game or asked for something else instead of
  // the game nobody can explain. Keeps its place in the queue.
  async changeRequest(
    callId: number,
    dto: ChangeGmCallRequestDto,
  ): Promise<ButtonCall> {
    const changed = await this.buttonCallModel.findOneAndUpdate(
      {
        _id: callId,
        location: dto.location,
        tableName: dto.tableName,
        type: ButtonCallTypeEnum.GAMEMASTERCALL,
        finishHour: { $exists: false },
      },
      {
        $set: {
          gmCallReason: dto.gmCallReason,
          // People who declined the previous game may know the new one.
          declinedBy: [],
          ...(dto.game !== undefined && { game: dto.game }),
        },
        $unset: {
          explainerUnavailable: '',
          ...(dto.game === undefined && { game: '' }),
        },
        $push: {
          tableNotices: {
            action: TableNoticeActionEnum.CHANGED,
            hour: nowHour(),
            gmCallReason: dto.gmCallReason,
            ...(dto.game !== undefined && { game: dto.game }),
          },
        },
      },
      { new: true },
    );
    if (!changed) {
      throw new NotFoundException('Call not found');
    }
    this.websocketGateway.emitButtonCallChanged(
      changed,
      ButtonCallActionEnum.ASSIGN,
    );
    return (await this.assign(callId)) ?? changed;
  }

  // The table's screen showed the "nobody can explain this game" message,
  // or the table closed it or cancelled the call from it. Kept on the call
  // so we can tell later whether the table saw it.
  async recordTableNotice(
    callId: number,
    dto: TableNoticeDto,
  ): Promise<ButtonCall> {
    const call = await this.buttonCallModel.findOneAndUpdate(
      {
        _id: callId,
        location: dto.location,
        tableName: dto.tableName,
        type: ButtonCallTypeEnum.GAMEMASTERCALL,
      },
      { $push: { tableNotices: { action: dto.action, hour: nowHour() } } },
      { new: true },
    );
    if (!call) {
      throw new NotFoundException('Call not found');
    }
    this.websocketGateway.emitButtonCallChanged(
      call,
      ButtonCallActionEnum.ASSIGN,
    );
    return call;
  }

  async claim(user: User, callId: number): Promise<ButtonCall> {
    const call = await this.findOpenCall(callId);
    const otherOpenCall = await this.buttonCallModel.exists({
      _id: { $ne: callId },
      date: call.date,
      type: { $in: ASSIGNED_CALL_TYPES },
      assignedTo: user._id,
      finishHour: { $exists: false },
    });
    if (otherOpenCall) {
      throw new BadRequestException(
        'You already have an assigned call. Close it before taking another one.',
      );
    }
    const hour = nowHour();
    const claimed = await this.buttonCallModel.findOneAndUpdate(
      { _id: callId, finishHour: { $exists: false } },
      {
        $set: { assignedTo: user._id, assignedHour: hour },
        $unset: { explainerUnavailable: '' },
        $pull: { declinedBy: user._id },
        $push: {
          assignmentHistory: {
            user: user._id,
            action: AssignmentActionEnum.CLAIMED,
            hour,
          },
        },
      },
      { new: true },
    );
    if (!claimed) {
      throw new NotFoundException('Call not found');
    }
    await this.leaveMiddlemanRole(user._id as string, claimed);
    this.websocketGateway.emitButtonCallChanged(
      claimed,
      ButtonCallActionEnum.ASSIGN,
    );
    await this.moveSameTableOrderCalls(claimed);
    return claimed;
  }

  // A break, explanation or middleman shift ended, or someone checked in:
  // assign calls that were waiting for a free game master right away.
  // Bursts of events collapse into a single run.
  @OnEvent(STAFF_AVAILABILITY_CHANGED)
  handleStaffAvailabilityChanged() {
    if (this.isPendingRunScheduled) {
      return;
    }
    this.isPendingRunScheduled = true;
    setImmediate(() => {
      this.isPendingRunScheduled = false;
      this.assignPendingCalls().catch((error) =>
        this.logger.error('Failed to assign pending button calls', error),
      );
    });
  }

  // Fallback for anything the availability event misses.
  @Cron(CronExpression.EVERY_30_SECONDS)
  async assignPendingCalls() {
    try {
      await this.endMiddlemenWithoutGameMasters(today());
      await this.markBusyMiddlemenAway(today());
      await this.handBackMiddlemen(today());
      await this.updateUpstairsDuties(today());
      await this.releaseCallsOfExplainers(today());
    } catch (error) {
      this.logger.error('Failed to update middleman / upstairs duty', error);
    }
    const pending = await this.buttonCallModel
      .find({
        date: today(),
        type: { $in: ASSIGNED_CALL_TYPES },
        finishHour: { $exists: false },
        assignedTo: { $exists: false },
      })
      .sort({ createdAt: 1 })
      .select('_id')
      .lean();
    // Oldest first and one at a time: each assignment changes who is free
    // for the next call, so parallel runs could pick the same person.
    for (const { _id } of pending) {
      try {
        await this.assign(_id);
      } catch (error) {
        this.logger.error(`Failed to assign button call ${_id}`, error);
      }
    }
    // Waiting calls come first: whoever is still free after them stands in
    // for a middleman away on a call. Queued like the assignments, so a new
    // call can't pick the same person meanwhile.
    const fill = this.assignmentQueue.then(async () => {
      await this.fillFreeMiddlemanRoles(today());
      await this.startPlannedMiddlemen(today());
    });
    this.assignmentQueue = fill.catch(() => undefined);
    try {
      await fill;
    } catch (error) {
      this.logger.error('Failed to fill the middleman role', error);
    }
  }

  // Every assignment, decline and take-over of game master and service
  // calls in the range, newest first.
  async findAssignmentEvents(query: CallReportQueryDto) {
    const filter: Record<string, unknown> = {
      type: { $in: ASSIGNED_CALL_TYPES },
      'assignmentHistory.0': { $exists: true },
    };
    if (query.location) filter.location = Number(query.location);
    if (query.after || query.before) {
      filter.date = {
        ...(query.after && { $gte: query.after }),
        ...(query.before && { $lte: query.before }),
      };
    }
    const calls = await this.buttonCallModel
      .find(filter)
      .select(
        'date location tableName type gmCallReason game assignmentHistory',
      )
      .lean();
    return calls
      .flatMap((call) =>
        toAssignmentEvents(call.assignmentHistory ?? []).map((event) => ({
          ...event,
          buttonCall: call._id,
          date: call.date,
          location: call.location,
          tableName: call.tableName,
          callType: call.type,
          gmCallReason: call.gmCallReason,
          // The game a decline was about, else the call's game.
          game: event.game ?? call.game,
        })),
      )
      .sort(
        (a, b) =>
          b.date.localeCompare(a.date) ||
          hourToSeconds(b.hour) - hourToSeconds(a.hour),
      );
  }

  private async findOpenCall(callId: number) {
    const call = await this.buttonCallModel.findById(callId).lean();
    if (!call || call.finishHour) {
      throw new NotFoundException('Call not found');
    }
    if (!isAssignedCallType(call.type)) {
      throw new BadRequestException(
        'Only game master and service calls are assigned',
      );
    }
    return call;
  }

  private async buildRequest(call: CallInfo): Promise<AssignmentRequest> {
    if (call.gmCallReason === GmCallReasonEnum.EXPLANATION) {
      return { reason: call.gmCallReason, game: call.game };
    }
    if (call.gmCallReason === GmCallReasonEnum.QUESTION) {
      // The table may name the game the question is about; it's their
      // current game unless they said they play another one.
      const gameplay = await this.findActiveGameplay(call);
      const activeGame = gameplay ? Number(gameplay.game) : undefined;
      const game = call.game ?? activeGame;
      return {
        reason: call.gmCallReason,
        game,
        // Whoever explained the game is asked first, if it's that game.
        mentorId:
          gameplay && game === activeGame
            ? (gameplay.mentor as unknown as string)
            : undefined,
      };
    }
    return { reason: call.gmCallReason };
  }

  // The game the table is currently playing: an unfinished gameplay if any,
  // otherwise the most recently started one.
  async getTableGame(location: number, tableName: string) {
    const gameplay = await this.findActiveGameplay({
      location,
      tableName,
      date: today(),
    });
    return { game: gameplay ? Number(gameplay.game) : null };
  }

  private async findActiveGameplay(
    call: Pick<CallInfo, 'tableName' | 'location' | 'date'>,
  ) {
    const table = await this.tableModel
      .findOne({
        name: call.tableName,
        location: call.location,
        date: call.date,
      })
      .sort({ _id: -1 })
      .select('gameplays')
      .lean();
    if (!table?.gameplays?.length) {
      return null;
    }
    const gameplays = await this.gameplayModel
      .find({ _id: { $in: table.gameplays } })
      .select('mentor game startHour finishHour')
      .lean();
    const byStart = (a: Gameplay, b: Gameplay) =>
      hourToSeconds(b.startHour) - hourToSeconds(a.startHour);
    return (
      gameplays.filter((g) => !g.finishHour).sort(byStart)[0] ??
      gameplays.sort(byStart)[0] ??
      null
    );
  }

  // Whether a table asking for an explanation of `game` gets someone now,
  // has to wait for a busy person in the cafe or for someone whose shift
  // starts later today, or can't be helped today at all. `excludedUsers`
  // (people who declined the call) don't count.
  async getGameAvailability(
    location: number,
    game: number,
    excludedUsers: string[] = [],
  ): Promise<{ status: GameAvailabilityStatus; availableFrom?: string }> {
    const date = today();
    const hour = nowHour();
    const candidates = await this.findCandidates(
      location,
      date,
      hour,
      excludedUsers,
    );
    if (candidates.some((c) => c.knownGames.has(game))) {
      return { status: GameAvailabilityStatus.AVAILABLE };
    }

    const [checkInByUser, { slots, locationShifts }] = await Promise.all([
      this.findCheckInByUser(location, date),
      this.findShiftSlots(location, date),
    ]);
    // Outside operation for the day: never takes the call, so not counted
    // (findScheduledStaff leaves them out too), except a game manager.
    const scheduled = findScheduledStaff(slots, hour, locationShifts);
    const outsideOperation = new Set(findOutsideOperationStaff(slots));
    // Service staff of the day take no game master calls.
    const serviceStaff = new Set(findServiceStaff(slots));
    const knowers = await this.userModel
      .find({
        _id: { $in: [...checkInByUser.keys(), ...scheduled.keys()] },
        active: true,
        ...gameMasterCallRoleFilter(date),
        'userGames.game': game,
      })
      .select('_id role')
      .lean();
    const roleById = new Map(
      knowers.map((user) => [user._id as string, Number(user.role)]),
    );
    const isWorking = (id: string) =>
      checkInByUser.has(id) &&
      (!outsideOperation.has(id) ||
        takesCallsOutsideOperation(roleById.get(id) ?? 0, false));
    const knowerIds = knowers
      .map((user) => user._id as string)
      .filter((id) => !excludedUsers.includes(id) && !serviceStaff.has(id));

    // Someone in the cafe who knows the game is busy.
    if (knowerIds.some(isWorking)) {
      return { status: GameAvailabilityStatus.BUSY };
    }
    const arrivals = knowerIds
      .filter((id) => !isWorking(id) && scheduled.has(id))
      .map((id) => scheduled.get(id)!)
      .sort((a, b) => hourToSeconds(a) - hourToSeconds(b));
    if (arrivals.length > 0) {
      return {
        status: GameAvailabilityStatus.LATER,
        availableFrom: arrivals[0],
      };
    }
    return { status: GameAvailabilityStatus.UNAVAILABLE };
  }

  // Earliest open check-in hour of everyone in the cafe.
  private async findCheckInByUser(location: number, date: string) {
    const visits = await this.visitModel
      .find({
        date,
        location,
        finishHour: { $exists: false },
        status: { $ne: VisitStatus.WRONG_ENTRY },
      })
      .select('user startHour')
      .lean();
    const checkInByUser = new Map<string, string>();
    for (const visit of visits) {
      const userId = visit.user as string;
      const current = checkInByUser.get(userId);
      if (!current || hourToSeconds(visit.startHour) < hourToSeconds(current)) {
        checkInByUser.set(userId, visit.startHour);
      }
    }
    return checkInByUser;
  }

  async findCandidates(
    location: number,
    date: string,
    hour: string,
    excludedUsers: string[],
    callType: ButtonCallTypeEnum = ButtonCallTypeEnum.GAMEMASTERCALL,
    tableName?: string,
    gmCallReason?: string,
    // Also the middleman and the upstairs duty for any table, for the last
    // resort (see pickLastResort).
    { lastResort = false }: { lastResort?: boolean } = {},
  ): Promise<AssignmentCandidate[]> {
    const checkInByUser = await this.findCheckInByUser(location, date);
    const isServiceCall = isServiceCallType(callType);

    const [users, busyNow, shiftPlan, gameplays, calls, duty] =
      await Promise.all([
        this.userModel
          .find({
            _id: { $in: [...checkInByUser.keys()] },
            active: true,
            ...(isServiceCall
              ? { role: { $in: SERVICE_CALL_ROLES } }
              : gameMasterCallRoleFilter(date)),
          })
          .select('_id role userGames')
          .lean(),
        this.findBusyUserIds(location, date),
        this.findShiftSlots(location, date),
        this.gameplayModel
          .find({ date, location })
          .select('mentor startHour')
          .lean(),
        this.buttonCallModel
          .find({
            date,
            location,
            type: { $in: ASSIGNED_CALL_TYPES },
            assignedTo: { $exists: true },
          })
          .select('type gmCallReason assignedTo assignedHour finishHour')
          .lean(),
        this.upstairsDutyModel
          .findOne({ location, date, finishHour: { $exists: false } })
          .select('user')
          .lean(),
      ]);

    // Someone already handling a call gets no other call until it's closed.
    const openCalls = calls.filter((c) => !c.finishHour);
    const handlingCall = openCalls.map((c) => c.assignedTo);
    // The upstairs duty takes only upstairs calls, first and possibly
    // several at once. The bar's call for ready orders going upstairs goes
    // to them only when free and nobody else is (see pickLastResort).
    const dutyId = duty ? String(duty.user) : undefined;
    const isUpstairsCall =
      !!tableName &&
      callType !== ButtonCallTypeEnum.ORDERREADYCALL &&
      (await this.isUpstairs(location, date, tableName));
    const dutyTakesIt =
      !!dutyId &&
      isUpstairsCall &&
      upstairsDutyCanTake(
        openCalls.filter((c) => c.assignedTo === dutyId),
        { type: callType, gmCallReason },
      );
    // Without a table (e.g. asking who could explain a game) the duty
    // counts as anyone else.
    const dutyExcluded = !!dutyId && !!tableName && !dutyTakesIt && !lastResort;
    // Service staff and outside operation are set for the whole day.
    const serviceStaff = new Set(findServiceStaff(shiftPlan.slots));
    const outsideOperation = new Set(
      findOutsideOperationStaff(shiftPlan.slots),
    );
    const shiftEnds = findShiftEnds(shiftPlan.slots, shiftPlan.locationShifts);
    const gameSpecialists = isServiceCall
      ? new Set<string>()
      : gameSpecialistsAmong(users, serviceStaff, outsideOperation);
    const excluded = new Set([
      ...busyNow.busy,
      // The middleman gets calls only through a stand-in or as the last
      // resort (see assignNow).
      ...(lastResort ? [] : busyNow.middlemen),
      ...excludedUsers,
      ...handlingCall.filter((id) => !(dutyTakesIt && id === dutyId)),
      ...(dutyExcluded ? [dutyId] : []),
    ]);

    // Baristas, and the bar chef on a day they don't run the bar. Marked
    // service staff for the day, they work as service staff instead.
    const actsAsBarista = (userId: string, role: number) =>
      !serviceStaff.has(userId) &&
      (role === RoleEnum.BARISTA ||
        (role === RoleEnum.BARCHEF && !outsideOperation.has(userId)));
    const baristasCanHelp =
      isServiceCall &&
      users.some((user) =>
        actsAsBarista(user._id as string, Number(user.role)),
      ) &&
      !openCalls.some((c) => c.type === ButtonCallTypeEnum.ORDERCALL) &&
      // The bar's own call for ready orders comes from downstairs.
      (callType === ButtonCallTypeEnum.ORDERREADYCALL ||
        !(await this.isUpstairs(location, date, tableName))) &&
      !(await this.hasWaitingOrders(location));

    return (
      users
        .filter((user) => !excluded.has(user._id))
        // A game master working as service staff takes no game master calls.
        .filter((user) => isServiceCall || !serviceStaff.has(user._id))
        // Nobody starts a long game master call just before leaving.
        .filter(
          (user) =>
            isServiceCall ||
            !leavingTooSoonFor(
              gmCallReason,
              shiftEnds.get(user._id as string),
              hour,
            ),
        )
        // "Operasyon Dışı" take no calls, with the game manager exception.
        .filter(
          (user) =>
            !outsideOperation.has(user._id) ||
            takesCallsOutsideOperation(Number(user.role), isServiceCall),
        )
        .filter(
          (user) =>
            !actsAsBarista(user._id as string, Number(user.role)) ||
            baristasCanHelp,
        )
        .map((user) => {
          const userId = user._id as string;
          const role = Number(user.role);
          const isServiceStaff = serviceStaff.has(userId);
          const ownGameplays = gameplays.filter(
            (g) => (g.mentor as unknown as string) === userId,
          );
          const ownCalls = calls.filter((c) => c.assignedTo === userId);
          const activityHours = [
            checkInByUser.get(userId)!,
            ...ownGameplays.map((g) => g.startHour),
            // A call counts from when it was closed: whoever just finished
            // a long call goes to the back of the line.
            ...ownCalls
              .map((c) => c.finishHour ?? c.assignedHour)
              .filter(Boolean),
          ];
          return {
            userId,
            role,
            knownGames: new Set(
              (user.userGames ?? []).map((ug) => Number(ug.game)),
            ),
            lastActivity: Math.max(...activityHours.map(hourToSeconds)),
            gameplayCountToday: ownGameplays.length,
            recentRate: recentExplanationRate(
              ownGameplays.map((g) => g.startHour),
              checkInByUser.get(userId)!,
              hour,
            ),
            // GM marked service staff for the day, or someone in the service
            // role (only candidates for service calls).
            isServiceStaff: isServiceStaff || role === RoleEnum.SERVICE,
            isGameSpecialist: gameSpecialists.has(userId),
            tier:
              dutyTakesIt && userId === dutyId
                ? UPSTAIRS_DUTY_TIER
                : isServiceCall
                ? serviceCallTier(
                    role,
                    isServiceStaff,
                    actsAsBarista(userId, role),
                  )
                : gmCallTier(role, outsideOperation.has(userId)),
          };
        })
    );
  }

  // Tables from 20 up and event tables are upstairs; a call without a table
  // counts as upstairs, so no barista leaves the bar for it.
  private async isUpstairs(location: number, date: string, tableName?: string) {
    if (!tableName) return true;
    if (isUpstairsTableName(tableName)) return true;
    const table = await this.tableModel
      .findOne({ name: tableName, location, date })
      .sort({ _id: -1 })
      .select('type')
      .lean();
    return table?.type === TableTypes.ACTIVITY;
  }

  // An order of today at the location still waiting for confirmation or
  // being prepared. Orders held until the table's food is ready don't count.
  private async hasWaitingOrders(location: number) {
    const startOfToday = cafeStartOfToday();
    const waiting = await this.orderModel.exists({
      location,
      status: { $in: [OrderStatus.CONFIRMATIONREQ, OrderStatus.PENDING] },
      waitsForFood: { $ne: true },
      createdAt: { $gte: startOfToday },
    });
    return !!waiting;
  }

  // People explaining a game or on a break / busy right now, and the
  // middlemen.
  private async findBusyUserIds(location: number, date: string) {
    const open = { date, finishHour: { $exists: false } };
    const [explaining, onBreak, middlemen] = await Promise.all([
      this.gameplayTimeModel
        .find({ ...open, location })
        .select('user')
        .lean(),
      this.breakModel.find(open).select('user').lean(),
      this.findMiddlemanIds(date),
    ]);
    const ids = (records: { user: unknown }[]) =>
      records.map((record) => record.user as string);
    return {
      busy: [...ids(explaining), ...ids(onBreak)],
      middlemen,
    };
  }

  // The middlemen, and a middleman away while someone stands in. Someone
  // who ended the role by hand gets calls like anyone else meanwhile.
  private async findMiddlemanIds(date: string) {
    const records = await this.middlemanModel
      .find({ date, finishHour: { $exists: false } })
      .select('user coveringFor location')
      .lean();
    const resting = new Set<string>();
    const locations = new Set(
      records.filter((r) => r.coveringFor).map((r) => Number(r.location)),
    );
    for (const location of locations) {
      for (const id of await this.findRestingMiddlemen(location, date)) {
        resting.add(id);
      }
    }
    return records.flatMap((r) =>
      [
        r.user,
        r.coveringFor && !resting.has(String(r.coveringFor))
          ? r.coveringFor
          : undefined,
      ]
        .filter(Boolean)
        .map(String),
    );
  }

  // The day's shift slots, with the location's shift definitions that hold
  // the end hour when a slot doesn't.
  private async findShiftSlots(location: number, date: string) {
    const [shift, locationDoc] = await Promise.all([
      this.shiftModel.findOne({ day: date, location }).select('shifts').lean(),
      this.locationModel.findById(location).select('shifts').lean(),
    ]);
    return {
      slots: shift?.shifts ?? [],
      locationShifts: locationDoc?.shifts ?? [],
    };
  }
}
