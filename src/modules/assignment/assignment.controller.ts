import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiResponse, ApiTags } from '@nestjs/swagger';
import { ReqUser } from '../user/user.decorator';
import { RoleEnum } from '../user/user.dto';
import { User } from '../user/user.schema';
import {
  AssignmentQueryDto,
  CreateAssignmentDto,
  CreateGameAssignmentDto,
  UpdateAssignmentDto,
} from './assignment.dto';
import { Assignment } from './assignment.schema';
import { AssignmentService } from './assignment.service';

// Creating, editing and cancelling assignments is Manager-only. Learners and
// verifiers use the /users game-learning endpoints, which check their own rights.
export function assertAssignmentManager(user?: User) {
  if (user?.role?._id !== RoleEnum.MANAGER) {
    throw new HttpException('Forbidden', HttpStatus.FORBIDDEN);
  }
}

@ApiTags('Assignment')
@Controller('assignments')
export class AssignmentController {
  constructor(private readonly assignmentService: AssignmentService) {}

  @ApiResponse({ type: Assignment })
  @Post()
  async create(
    @Body() createAssignmentDto: CreateAssignmentDto,
    @ReqUser() user: User,
  ) {
    assertAssignmentManager(user);
    return this.assignmentService.createAssignment(createAssignmentDto);
  }

  @ApiResponse({ type: [Assignment] })
  @Post('game')
  async createGameAssignments(
    @Body() createGameAssignmentDto: CreateGameAssignmentDto,
    @ReqUser() user: User,
  ) {
    assertAssignmentManager(user);
    return this.assignmentService.createGameAssignments(
      createGameAssignmentDto,
      user,
    );
  }

  @ApiResponse({ type: [Assignment] })
  @Get()
  async findAll(@Query() query: AssignmentQueryDto) {
    return this.assignmentService.getAllAssignments(query);
  }

  @ApiResponse({ type: Assignment })
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.assignmentService.findById(id);
  }

  @ApiResponse({ type: Assignment })
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body() updateAssignmentDto: UpdateAssignmentDto,
    @ReqUser() user: User,
  ) {
    assertAssignmentManager(user);
    return this.assignmentService.updateAssignment(
      id,
      updateAssignmentDto,
      user,
    );
  }

  @ApiResponse({ type: Assignment })
  @Delete(':id')
  async delete(@Param('id') id: string, @ReqUser() user: User) {
    assertAssignmentManager(user);
    return this.assignmentService.deleteAssignment(id, user);
  }
}
