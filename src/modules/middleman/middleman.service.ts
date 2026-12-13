import { EventEmitter2 } from '@nestjs/event-emitter';
import { STAFF_AVAILABILITY_CHANGED } from '../../lib/events';
import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { format, subDays } from 'date-fns';
import { FilterQuery, Model } from 'mongoose';
import { ActivityType } from '../activity/activity.dto';
import { ActivityService } from '../activity/activity.service';
import { UserService } from '../user/user.service';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import { computeDurationMinutes } from 'src/utils/timeUtils';
import {
  buildPaginationParams,
  buildSortObject,
  totalPages,
} from 'src/utils/queryUtils';
import {
  assertFound,
  toPlainObject,
  tryAddActivity,
  wrapHttpException,
} from 'src/utils/serviceUtils';
import { cafeHour, cafeToday } from 'src/utils/cafeTime';
import { extractRefId } from 'src/utils/tsUtils';
import {
  isMiddlemanHours,
  isPastMiddlemanHours,
  MIDDLEMAN_UNTIL,
} from '../buttonCall/buttonCall.assignment';
import {
  CreateMiddlemanDto,
  MiddlemanQueryDto,
  UpdateMiddlemanDto,
} from './middleman.dto';
import { Break } from '../break/break.schema';
import { ButtonCall } from '../buttonCall/schemas/buttonCall.schema';
import { GameplayTime } from '../gameplaytime/gameplaytime.schema';
import { Location } from '../location/location.schema';
import { Shift } from '../shift/shift.schema';
import { UpstairsDuty } from '../upstairsDuty/upstairsDuty.schema';
import { Middleman } from './middleman.schema';
import { middlemanGameWeights } from '../buttonCall/buttonCall.assignment';
import { findMiddlemanShares } from './middlemanShare';
import {
  MiddlemanPlan,
  MiddlemanPlanSource,
  setMiddlemanPlan,
} from './middlemanPlan.schema';

@Injectable()
export class MiddlemanService {
  constructor(
    @InjectModel(Middleman.name) private middlemanModel: Model<Middleman>,
    @InjectModel(MiddlemanPlan.name)
    private middlemanPlanModel: Model<MiddlemanPlan>,
    @InjectModel(Shift.name) private shiftModel: Model<Shift>,
    @InjectModel(Location.name) private locationModel: Model<Location>,
    @InjectModel(ButtonCall.name) private buttonCallModel: Model<ButtonCall>,
    @InjectModel(Break.name) private breakModel: Model<Break>,
    @InjectModel(GameplayTime.name)
    private gameplayTimeModel: Model<GameplayTime>,
    @InjectModel(UpstairsDuty.name)
    private upstairsDutyModel: Model<UpstairsDuty>,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly userService: UserService,
    private readonly activityService: ActivityService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async create(createMiddlemanDto: CreateMiddlemanDto): Promise<Middleman> {
    return wrapHttpException(async () => {
      const hour = cafeHour(false);
      if (isPastMiddlemanHours(hour)) {
        throw new HttpException(
          'No middleman after 22:00',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!isMiddlemanHours(hour)) {
        throw new HttpException(
          'No middleman before 14:00',
          HttpStatus.BAD_REQUEST,
        );
      }
      // The upstairs duty never takes the middleman role.
      const onUpstairsDuty = await this.upstairsDutyModel.exists({
        user: createMiddlemanDto.user,
        location: createMiddlemanDto.location,
        date: createMiddlemanDto.date,
        finishHour: { $exists: false },
      });
      if (onUpstairsDuty) {
        throw new HttpException(
          'The upstairs duty cannot be the middleman',
          HttpStatus.BAD_REQUEST,
        );
      }
      const existingActive = await this.middlemanModel.findOne({
        location: createMiddlemanDto.location,
        finishHour: { $exists: false },
      });

      // Taking the role yourself makes you the day's middleman. Only a
      // middleman who is there (not away on a call or busy, not just
      // standing in) keeps it.
      const replaces =
        !!existingActive &&
        String(extractRefId(existingActive.user)) !== createMiddlemanDto.user &&
        (!!existingActive.awayOnCall ||
          !!existingActive.awayOnBreak ||
          !!existingActive.coveringFor);
      if (existingActive && !replaces) {
        throw new HttpException(
          'There is already an active middleman for this location',
          HttpStatus.CONFLICT,
        );
      }
      if (replaces) {
        await this.middlemanModel.updateOne(
          { _id: existingActive._id, finishHour: { $exists: false } },
          { $set: { finishHour: hour } },
        );
      }

      const record = await this.middlemanModel.create(createMiddlemanDto);
      await setMiddlemanPlan(this.middlemanPlanModel, {
        location: createMiddlemanDto.location,
        date: createMiddlemanDto.date,
        user: createMiddlemanDto.user,
        source: MiddlemanPlanSource.MANUAL,
      });
      await tryAddActivity(
        this.activityService,
        this.userService,
        createMiddlemanDto.user,
        ActivityType.START_MIDDLEMAN,
        toPlainObject(record),
        'start middleman',
      );
      this.websocketGateway.emitMiddlemanChanged();
      this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
      return record;
    }, 'Failed to create middleman record');
  }

  async findAll(query: MiddlemanQueryDto) {
    const {
      user,
      location,
      date,
      after,
      before,
      page = 1,
      limit = 10,
      sort = 'createdAt',
      asc = -1,
    } = query;

    const filter: FilterQuery<Middleman> = {};
    if (user) filter.user = user;
    if (location) filter.location = location;

    const rangeFilter: { $gte?: Date; $lte?: Date } = {};
    if (after) rangeFilter.$gte = new Date(after);
    if (before) {
      const end = new Date(before);
      end.setHours(23, 59, 59, 999);
      rangeFilter.$lte = end;
    }
    if (Object.keys(rangeFilter).length) filter.createdAt = rangeFilter;

    if (date) filter.date = date;

    const { pageNum, limitNum, skip } = buildPaginationParams(page, limit);
    const sortObject = buildSortObject(sort, asc);

    const [data, totalNumber] = await Promise.all([
      this.middlemanModel
        .find(filter)
        .sort(sortObject)
        .skip(skip)
        .limit(limitNum)
        .lean()
        .exec(),
      this.middlemanModel.countDocuments(filter),
    ]);

    const dataWithDuration = data.map(
      (record: { startHour?: string; finishHour?: string }) => ({
        ...record,
        duration: computeDurationMinutes(
          record.startHour ?? '',
          record.finishHour ?? '',
        ),
      }),
    );

    return {
      data: dataWithDuration,
      totalNumber,
      totalPages: totalPages(totalNumber, limitNum),
      page: pageNum,
      limit: limitNum,
    };
  }

  async findById(id: string): Promise<Middleman> {
    const record = await this.middlemanModel.findById(id);
    assertFound(record, 'Middleman record not found');
    return record;
  }

  async findByLocation(location: number): Promise<Middleman[]> {
    return this.middlemanModel
      .find({ location, finishHour: { $exists: false } })
      .populate('user', 'name')
      .sort({ date: -1 })
      .lean()
      .exec() as Promise<Middleman[]>;
  }

  // Each person's middleman time and time worked in the middleman hours,
  // up to today.
  async findShares(after: string, before: string) {
    const today = cafeToday();
    const shares = await findMiddlemanShares(
      {
        middleman: this.middlemanModel,
        shift: this.shiftModel,
        location: this.locationModel,
        buttonCall: this.buttonCallModel,
        break: this.breakModel,
        gameplayTime: this.gameplayTimeModel,
      },
      after,
      before && before < today ? before : today,
    );
    // The game weight the day's pick uses, here against the average of
    // the people listed (the pick compares the day's candidates).
    const users = await this.userService.findUsersByIds([...shares.keys()]);
    const knownGames = new Map(
      users.map((u) => [String(u._id), u.userGames?.length ?? 0]),
    );
    const weights = middlemanGameWeights(knownGames);
    return [...shares].map(([user, share]) => ({
      user,
      ...share,
      knownGames: knownGames.get(user) ?? 0,
      gameWeight: weights.get(user) ?? 1,
    }));
  }

  async findByDate(date: string): Promise<Middleman[]> {
    return this.middlemanModel
      .find({ date })
      .populate('user', 'name')
      .sort({ startHour: 1 })
      .lean()
      .exec() as Promise<Middleman[]>;
  }

  async update(
    id: string,
    updateDto: UpdateMiddlemanDto,
    requestingUserId?: string,
  ): Promise<Middleman> {
    return wrapHttpException(async () => {
      const updated = await this.middlemanModel.findByIdAndUpdate(
        id,
        updateDto.finishHour
          ? { ...updateDto, endedManually: true }
          : updateDto,
        { new: true },
      );
      assertFound(updated, 'Middleman record not found');

      if (updateDto.finishHour) {
        const middlemanUserId = String(extractRefId(updated.user));
        const closedByOther =
          requestingUserId && requestingUserId !== middlemanUserId;

        if (closedByOther) {
          await tryAddActivity(
            this.activityService,
            this.userService,
            requestingUserId,
            ActivityType.FINISH_MIDDLEMAN_BY_MANAGER,
            toPlainObject(updated),
            'finish middleman by manager',
          );
        } else {
          await tryAddActivity(
            this.activityService,
            this.userService,
            updated.user,
            ActivityType.FINISH_MIDDLEMAN,
            toPlainObject(updated),
            'finish middleman',
          );
        }
      }

      this.websocketGateway.emitMiddlemanChanged();
      this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
      return updated;
    }, 'Failed to update middleman record');
  }

  async delete(id: string): Promise<Middleman> {
    const deleted = await this.middlemanModel.findByIdAndDelete(id);
    assertFound(deleted, 'Middleman record not found');
    this.websocketGateway.emitMiddlemanChanged();
    this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
    return deleted;
  }

  // The middleman role ends at 22:00 (and a stand-in's with it).
  async closeForTheNight(): Promise<number> {
    const open = await this.middlemanModel.find({
      finishHour: { $exists: false },
    });
    if (open.length === 0) return 0;
    await this.middlemanModel.updateMany(
      { _id: { $in: open.map((m) => m._id) }, finishHour: { $exists: false } },
      { $set: { finishHour: MIDDLEMAN_UNTIL } },
    );
    for (const record of open) {
      record.finishHour = MIDDLEMAN_UNTIL;
      await tryAddActivity(
        this.activityService,
        this.userService,
        record.user,
        ActivityType.FINISH_MIDDLEMAN_AUTO,
        toPlainObject(record),
        'close middleman for the night',
      );
    }
    this.websocketGateway.emitMiddlemanChanged();
    this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
    return open.length;
  }

  async autoCloseStale(): Promise<number> {
    const yesterdayDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const yesterday = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Istanbul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(yesterdayDate);

    const stale = await this.middlemanModel.find({
      finishHour: { $exists: false },
      date: yesterday,
    });

    if (stale.length === 0) return 0;

    await this.middlemanModel.updateMany(
      { _id: { $in: stale.map((s) => s._id) } },
      { $set: { finishHour: '23:59' } },
    );

    for (const record of stale) {
      record.finishHour = '23:59';
      await tryAddActivity(
        this.activityService,
        this.userService,
        record.user,
        ActivityType.FINISH_MIDDLEMAN_AUTO,
        toPlainObject(record),
        'auto-close stale middleman',
      );
    }

    this.websocketGateway.emitMiddlemanChanged();
    this.eventEmitter.emit(STAFF_AVAILABILITY_CHANGED);
    return stale.length;
  }
}
