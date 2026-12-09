import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, PipelineStage } from 'mongoose';
import { ActivityType } from '../activity/activity.dto';
import { ActivityService } from '../activity/activity.service';
import { User } from '../user/user.schema';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import {
  AssignmentPriorityEnum,
  AssignmentQueryDto,
  AssignmentStatusEnum,
  AssignmentTypeEnum,
  CreateAssignmentDto,
  CreateGameAssignmentDto,
  UpdateAssignmentDto,
} from './assignment.dto';
import { Assignment } from './assignment.schema';

@Injectable()
export class AssignmentService {
  constructor(
    @InjectModel(Assignment.name) private assignmentModel: Model<Assignment>,
    private readonly websocketGateway: AppWebSocketGateway,
    private readonly activityService: ActivityService,
  ) {}

  private normalizeQueryValues(value?: string | string[]) {
    if (!value) {
      return [] as string[];
    }

    const values = Array.isArray(value) ? value : [value];
    return values.map((item) => item.trim()).filter(Boolean);
  }

  private normalizeSubjectEntityValues(value?: string | string[]) {
    if (!value) {
      return [] as Array<string | number>;
    }

    const values = Array.isArray(value) ? value : [value];
    return values
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => (/^-?\d+$/.test(item) ? Number(item) : item));
  }

  async createAssignment(
    createAssignmentDto: CreateAssignmentDto,
  ): Promise<Assignment> {
    if (!createAssignmentDto.assignedTo) {
      throw new HttpException(
        'Assigned user is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const assignment = await this.assignmentModel.create({
      ...createAssignmentDto,
      status: createAssignmentDto.status ?? AssignmentStatusEnum.DRAFT,
      priority: createAssignmentDto.priority ?? AssignmentPriorityEnum.MEDIUM,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    this.websocketGateway.emitAssignmentChanged();

    return assignment;
  }

  async createGameAssignments(
    createGameAssignmentDto: CreateGameAssignmentDto,
    user?: User,
  ): Promise<Assignment[]> {
    const uniqueAssignedUsers = Array.from(
      new Set(
        (createGameAssignmentDto.assignUsers ?? [])
          .map((userId) => userId?.trim())
          .filter(Boolean),
      ),
    );

    if (uniqueAssignedUsers.length === 0) {
      throw new HttpException(
        'At least one assigned user is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const verifier = createGameAssignmentDto.verifier?.trim() || undefined;
    if (verifier && uniqueAssignedUsers.includes(verifier)) {
      throw new HttpException(
        'The verifier cannot verify their own assignment',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    if (createGameAssignmentDto.dueDate < now) {
      throw new HttpException(
        'Due date cannot be earlier than the creation date',
        HttpStatus.BAD_REQUEST,
      );
    }

    const baseData = {
      title: createGameAssignmentDto.title ?? 'Game Assignment',
      description: createGameAssignmentDto.description,
      assignmentType: AssignmentTypeEnum.GAME_LEARNING,
      assignedBy: createGameAssignmentDto.assignedBy,
      subject: {
        entityType: 'game',
        entityId: createGameAssignmentDto.gameId,
      },
      dueDate: createGameAssignmentDto.dueDate,
      status: AssignmentStatusEnum.ASSIGNED,
      priority:
        createGameAssignmentDto.priority ?? AssignmentPriorityEnum.MEDIUM,
      payload: createGameAssignmentDto.payload ?? {},
      ...(verifier ? { verifier } : {}),
      ...(createGameAssignmentDto.autoVerify ? { autoVerify: true } : {}),
      createdAt: now,
      updatedAt: now,
    };

    const createdAssignments: Assignment[] = [];

    for (const assignedUserId of uniqueAssignedUsers) {
      const assignment = await this.assignmentModel.create({
        ...baseData,
        assignedTo: assignedUserId,
      });

      createdAssignments.push(assignment);

      if (user) {
        this.activityService
          .addActivity(user, ActivityType.CREATE_GAME_ASSIGNMENT, assignment)
          .catch((error) => {
            console.error(
              'Failed to add create game assignment activity:',
              error,
            );
          });
      }
    }

    this.websocketGateway.emitAssignmentChanged();

    return createdAssignments;
  }

  async getAllAssignments(query: AssignmentQueryDto) {
    const {
      search,
      status,
      assignmentType,
      priority,
      assignedBy,
      assignedTo,
      verifier,
      subjectEntityType,
      subjectEntityId,
      subjectId,
      after,
      before,
      page = 1,
      limit = 50,
      sort,
      asc,
    } = query;

    const filter: Record<string, unknown> = {};
    const IST_OFFSET_MS = 3 * 60 * 60 * 1000;

    if (status) {
      const statusArray = status
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      filter.status =
        statusArray.length > 1
          ? { $in: statusArray }
          : statusArray[0] ?? status;
    }
    if (assignmentType) {
      const assignmentTypeArray = assignmentType
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      filter.assignmentType =
        assignmentTypeArray.length > 1
          ? { $in: assignmentTypeArray }
          : assignmentTypeArray[0] ?? assignmentType;
    }
    if (priority) {
      filter.priority = priority;
    }
    if (assignedBy) {
      const assignedByArray = assignedBy
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      filter.assignedBy =
        assignedByArray.length > 1
          ? { $in: assignedByArray }
          : assignedByArray[0] ?? assignedBy;
    }
    if (verifier) {
      const verifierArray = verifier
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      filter.verifier =
        verifierArray.length > 1
          ? { $in: verifierArray }
          : verifierArray[0] ?? verifier;
    }
    if (assignedTo) {
      const assignedToArray = assignedTo
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      filter.assignedTo =
        assignedToArray.length > 1
          ? { $in: assignedToArray }
          : assignedToArray[0] ?? assignedTo;
    }
    if (subjectEntityType) {
      filter['subject.entityType'] = subjectEntityType;
    }
    const subjectEntityIds = this.normalizeSubjectEntityValues(
      subjectId ?? subjectEntityId,
    );
    if (subjectEntityIds.length > 0) {
      filter['subject.entityId'] =
        subjectEntityIds.length > 1
          ? { $in: subjectEntityIds }
          : subjectEntityIds[0];
    }
    if (search) {
      filter.$or = [
        { title: { $regex: new RegExp(search, 'i') } },
        { description: { $regex: new RegExp(search, 'i') } },
        { assignmentType: { $regex: new RegExp(search, 'i') } },
        { 'subject.entityType': { $regex: new RegExp(search, 'i') } },
      ];
    }

    if (after) {
      let startUtc: Date;
      if (/^\d{4}-\d{2}-\d{2}$/.test(after)) {
        const [year, month, day] = after.split('-').map(Number);
        const istStart = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
        startUtc = new Date(istStart.getTime() - IST_OFFSET_MS);
      } else {
        const parsedDate = new Date(after);
        startUtc = new Date(parsedDate.getTime() - IST_OFFSET_MS);
      }
      filter.createdAt = { $gte: startUtc };
    }

    if (before) {
      let endUtc: Date;
      if (/^\d{4}-\d{2}-\d{2}$/.test(before)) {
        const [year, month, day] = before.split('-').map(Number);
        const istEnd = new Date(
          Date.UTC(year, month - 1, day, 23, 59, 59, 999),
        );
        endUtc = new Date(istEnd.getTime() - IST_OFFSET_MS);
      } else {
        const parsedDate = new Date(before);
        endUtc = new Date(parsedDate.getTime() - IST_OFFSET_MS);
      }
      filter.createdAt = {
        ...(typeof filter.createdAt === 'object' && filter.createdAt !== null
          ? filter.createdAt
          : {}),
        $lte: endUtc,
      };
    }

    const pageNum = Number(page);
    const limitNum = Number(limit);
    const skip = (pageNum - 1) * limitNum;

    const sortStage: Record<string, 1 | -1> = {};
    if (sort) {
      const sortDirection: 1 | -1 = asc && Number(asc) === 1 ? 1 : -1;
      sortStage[sort] = sortDirection;
    } else {
      sortStage.statusSortPriority = 1;
      sortStage.createdAt = -1;
    }

    const userLookupPipeline = [
      { $project: { name: 1, fullName: 1, imageUrl: 1, role: 1 } },
    ];

    const pipeline: PipelineStage[] = [
      { $match: filter },
      {
        $addFields: {
          statusSortPriority: {
            $switch: {
              // `then` here is the MongoDB $switch branch field, not a Promise executor.
              branches: [
                {
                  case: { $eq: ['$status', AssignmentStatusEnum.OVERDUE] },
                  then: 0, // NOSONAR
                },
                {
                  // Learned, waiting for the verifier: keep these on the first page.
                  case: { $eq: ['$status', AssignmentStatusEnum.IN_PROGRESS] },
                  then: 1, // NOSONAR
                },
                {
                  case: { $eq: ['$status', AssignmentStatusEnum.ASSIGNED] },
                  then: 2, // NOSONAR
                },
                {
                  case: { $eq: ['$status', AssignmentStatusEnum.COMPLETED] },
                  then: 3, // NOSONAR
                },
              ],
              default: 4,
            },
          },
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'assignedBy',
          foreignField: '_id',
          as: 'assignedBy',
          pipeline: userLookupPipeline,
        },
      },
      { $unwind: { path: '$assignedBy', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'users',
          localField: 'assignedTo',
          foreignField: '_id',
          as: 'assignedTo',
          pipeline: userLookupPipeline,
        },
      },
      { $unwind: { path: '$assignedTo', preserveNullAndEmptyArrays: true } },
      { $sort: sortStage },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [{ $skip: skip }, { $limit: limitNum }],
        },
      },
      { $unwind: { path: '$metadata', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          data: 1,
          totalNumber: { $ifNull: ['$metadata.total', 0] },
        },
      },
    ];

    const results = await this.assignmentModel.aggregate(pipeline);
    const totalNumber = results[0]?.totalNumber ?? 0;
    const data = results[0]?.data ?? [];

    return {
      data,
      totalNumber,
      totalPages: Math.ceil(totalNumber / limitNum),
      page: pageNum,
      limit: limitNum,
    };
  }

  async findById(id: string | number): Promise<Assignment | null> {
    const numericId = typeof id === 'string' ? Number(id) : id;

    if (Number.isNaN(numericId)) {
      return null;
    }

    return this.assignmentModel
      .findById(numericId)
      .populate('assignedBy', 'name fullName imageUrl role')
      .populate('assignedTo', 'name fullName imageUrl role')
      .exec();
  }

  async findGameLearningAssignmentByUserAndGame(
    userId: string,
    gameId: number,
  ): Promise<Assignment | null> {
    return this.assignmentModel
      .findOne({
        assignmentType: AssignmentTypeEnum.GAME_LEARNING,
        assignedTo: userId,
        'subject.entityId': { $in: [gameId, String(gameId)] },
        status: { $ne: AssignmentStatusEnum.CANCELLED },
      })
      .sort({ createdAt: -1 })
      .exec();
  }

  async updateAssignment(
    id: string | number,
    updateAssignmentDto: UpdateAssignmentDto,
    user?: User,
  ): Promise<Assignment> {
    const numericId = typeof id === 'string' ? Number(id) : id;

    if (Number.isNaN(numericId)) {
      throw new HttpException('Invalid assignment ID', HttpStatus.BAD_REQUEST);
    }

    const currentAssignment = await this.assignmentModel.findById(numericId);

    if (!currentAssignment) {
      throw new HttpException('Assignment not found', HttpStatus.NOT_FOUND);
    }

    const previousAssignment = currentAssignment.toObject() as Assignment;

    // The panel sends an empty string when the verifier select is cleared.
    if (updateAssignmentDto.verifier === '') {
      updateAssignmentDto = { ...updateAssignmentDto, verifier: null };
    }

    const nextAssignedTo = String(
      updateAssignmentDto.assignedTo ?? previousAssignment.assignedTo,
    );
    const nextVerifier =
      updateAssignmentDto.verifier === undefined
        ? previousAssignment.verifier
        : updateAssignmentDto.verifier;
    if (nextVerifier && String(nextVerifier) === nextAssignedTo) {
      throw new HttpException(
        'The verifier cannot verify their own assignment',
        HttpStatus.BAD_REQUEST,
      );
    }

    const assignment = await this.assignmentModel.findByIdAndUpdate(
      numericId,
      {
        ...updateAssignmentDto,
        updatedAt: new Date(),
        ...(updateAssignmentDto.status === AssignmentStatusEnum.CANCELLED
          ? { cancelledAt: new Date() }
          : {}),
        ...(updateAssignmentDto.status &&
        updateAssignmentDto.status !== AssignmentStatusEnum.CANCELLED
          ? { cancelledAt: null }
          : {}),
        ...(updateAssignmentDto.status === AssignmentStatusEnum.COMPLETED
          ? { completedAt: new Date() }
          : {}),
        ...(updateAssignmentDto.status &&
        updateAssignmentDto.status !== AssignmentStatusEnum.COMPLETED
          ? { completedAt: null }
          : {}),
      },
      { new: true },
    );

    if (!assignment) {
      throw new HttpException('Assignment not found', HttpStatus.NOT_FOUND);
    }

    if (user) {
      const isUncompleting =
        previousAssignment.status === AssignmentStatusEnum.COMPLETED &&
        updateAssignmentDto.status !== undefined &&
        updateAssignmentDto.status !== AssignmentStatusEnum.COMPLETED;

      (isUncompleting
        ? this.activityService.addActivity(
            user,
            ActivityType.UNCOMPLETE_GAME_ASSIGNMENT,
            assignment,
          )
        : this.activityService.addActivity(
            user,
            ActivityType.UPDATE_GAME_ASSIGNMENT,
            {
              currentAssignment: previousAssignment,
              newAssignment: assignment,
            },
          )
      ).catch((error) => {
        console.error('Failed to add update game assignment activity:', error);
      });
    }

    this.websocketGateway.emitAssignmentChanged();

    return assignment;
  }

  async markOverdueAssignments(
    now: Date = new Date(),
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const result = await this.assignmentModel.updateMany(
      {
        status: AssignmentStatusEnum.ASSIGNED,
        dueDate: { $exists: true, $lte: now },
      },
      {
        $set: { status: AssignmentStatusEnum.OVERDUE, updatedAt: now },
      },
    );

    if (result.modifiedCount > 0) {
      this.websocketGateway.emitAssignmentChanged();
    }

    return {
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
    };
  }

  async deleteAssignment(
    id: string | number,
    user?: User,
  ): Promise<Assignment> {
    const numericId = typeof id === 'string' ? Number(id) : id;

    if (Number.isNaN(numericId)) {
      throw new HttpException('Invalid assignment ID', HttpStatus.BAD_REQUEST);
    }

    const assignment = await this.assignmentModel.findById(numericId);

    if (!assignment) {
      throw new HttpException('Assignment not found', HttpStatus.NOT_FOUND);
    }

    assignment.status = AssignmentStatusEnum.CANCELLED;
    assignment.cancelledAt = new Date();
    assignment.updatedAt = new Date();

    await assignment.save();

    if (user) {
      this.activityService
        .addActivity(user, ActivityType.DELETE_GAME_ASSIGNMENT, assignment)
        .catch((error) => {
          console.error(
            'Failed to add delete game assignment activity:',
            error,
          );
        });
    }

    this.websocketGateway.emitAssignmentChanged();

    return assignment;
  }
}
