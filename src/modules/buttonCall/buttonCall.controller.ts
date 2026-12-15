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
import { Public } from '../auth/public.decorator';
import { ReqUser } from '../user/user.decorator';
import { User } from '../user/user.schema';
import { ButtonCallAssignmentService } from './buttonCall.assignment.service';
import { ButtonCallService } from './buttonCall.service';
import { CloseButtonCallDto } from './dto/close-buttonCall.dto';
import {
  ChangeGmCallRequestDto,
  TableNoticeDto,
  CheckGameAvailabilityDto,
  CreateButtonCallDto,
  DeclineButtonCallDto,
  CallReportQueryDto,
  TakeUpstairsDutyDto,
} from './dto/create-buttonCall.dto';
import { ButtonCall } from './schemas/buttonCall.schema';
import { UnmetExplanationRequestService } from './unmetExplanationRequest.service';
@ApiTags('ButtonCall')
@Controller('button-calls')
export class ButtonCallController {
  constructor(
    private readonly buttonCallService: ButtonCallService,
    private readonly buttonCallAssignmentService: ButtonCallAssignmentService,
    private readonly unmetExplanationRequestService: UnmetExplanationRequestService,
  ) {}

  @ApiResponse({ type: [ButtonCall] })
  @Public()
  @Get()
  getButtonCalls(
    @Query('date') date: string,
    @Query('location') location: number,
    @Query('type') type: string,
  ) {
    return this.buttonCallService.find(date, location, type);
  }

  // Active calls for the cafe TV screen, without staff-only details.
  @Public()
  @Get('/screen')
  getScreenButtonCalls(@Query('location') location: number) {
    if (!location) {
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
    return this.buttonCallService.findForScreen(Number(location));
  }

  // Declines, take-overs and automatic assignments, for the panel log.
  @Get('/assignment-events')
  findAssignmentEvents(@Query() query: CallReportQueryDto) {
    return this.buttonCallAssignmentService.findAssignmentEvents(query);
  }

  @Get('/query')
  findButtonCallsQuery(
    @Query('page') page: number,
    @Query('limit') limit: number,
    @Query('location') location?: number,
    @Query('tableName') tableName?: string,
    @Query('cancelledBy') cancelledBy?: string,
    @Query('date') date?: string,
    @Query('after') after?: string,
    @Query('before') before?: string,
    @Query('type') type?: string,
    @Query('sort') sort?: string,
    @Query('asc') asc?: number | '1' | '0' | '-1',
    @Query('search') search?: string,
  ) {
    return this.buttonCallService.findButtonCallsQuery({
      page,
      limit,
      location,
      tableName,
      cancelledBy,
      date,
      after,
      before,
      type,
      sort,
      asc,
      search,
    });
  }

  @Public()
  @ApiResponse({ type: ButtonCall })
  @Post()
  createButtonCall(
    @Body() createButtonCallDto: CreateButtonCallDto,
    @ReqUser() user?: User,
  ) {
    if (!createButtonCallDto.tableName || !createButtonCallDto.location) {
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
    return this.buttonCallService.create(createButtonCallDto, user);
  }

  @Public()
  @Get('/queue')
  getTodayQueuePosition(
    @Query('location') location: number,
    @Query('tableName') tableName: string,
  ) {
    return this.buttonCallService.getTodayQueuePositionsByType({
      location,
      tableName,
    });
  }

  // The game the table is playing, so a question can be about it. Only the
  // game is returned, not who explained it.
  @Public()
  @Get('/table-game')
  getTableGame(
    @Query('location') location: number,
    @Query('tableName') tableName: string,
  ) {
    return this.buttonCallAssignmentService.getTableGame(
      Number(location),
      tableName,
    );
  }

  // Asked by the table before requesting an explanation of a game. Records
  // an unmet request when nobody who knows the game is free.
  @Public()
  @Post('/game-availability')
  checkGameAvailability(@Body() dto: CheckGameAvailabilityDto) {
    return this.unmetExplanationRequestService.checkGameAvailability(dto);
  }

  // The table picked another game (or something else) after everyone who
  // knows the requested game declined.
  @Public()
  @Post('/:id/change-request')
  async changeGmCallRequest(
    @Param('id') id: number,
    @Body() dto: ChangeGmCallRequestDto,
  ) {
    const call = await this.buttonCallAssignmentService.changeRequest(
      Number(id),
      dto,
    );
    if (call.game) {
      await this.unmetExplanationRequestService.linkWaitingCall(call);
    }
    return call;
  }

  // The table's screen reports what it did with the "nobody can explain
  // this game" message.
  @Public()
  @Post('/:id/table-notice')
  recordTableNotice(@Param('id') id: number, @Body() dto: TableNoticeDto) {
    return this.buttonCallAssignmentService.recordTableNotice(Number(id), dto);
  }

  @Get('/unmet-explanation-requests')
  findUnmetExplanationRequests(@Query() query: CallReportQueryDto) {
    return this.unmetExplanationRequestService.findAll(query);
  }

  @ApiResponse({ type: ButtonCall })
  @Patch()
  closeButtonCall(
    @ReqUser() user: User,
    @Body() closeButtonCallDto: CloseButtonCallDto,
  ) {
    return this.buttonCallService.close(user, closeButtonCallDto);
  }

  // The assigned game master can't go; the call moves to the next person.
  @ApiResponse({ type: ButtonCall })
  @Post('/:id/decline')
  declineButtonCall(
    @ReqUser() user: User,
    @Param('id') id: number,
    @Body() dto: DeclineButtonCallDto,
  ) {
    return this.buttonCallAssignmentService.decline(user, Number(id), dto);
  }

  // Someone takes the upstairs duty over, like the middleman role.
  @Post('/upstairs-duty/take')
  takeUpstairsDuty(@ReqUser() user: User, @Body() dto: TakeUpstairsDutyDto) {
    return this.buttonCallAssignmentService.takeUpstairsDuty(
      user,
      Number(dto.location),
    );
  }

  @ApiResponse({ type: ButtonCall })
  @Post('/:id/claim')
  claimButtonCall(@ReqUser() user: User, @Param('id') id: number) {
    return this.buttonCallAssignmentService.claim(user, Number(id));
  }

  @Delete('/:id')
  deleteButtonCall(@Param('id') id: number) {
    return this.buttonCallService.remove(id);
  }

  @ApiResponse({ type: ButtonCall })
  @Post('close-from-panel')
  closeButtonCallFromPanel(
    @ReqUser() user: User,
    @Body() closeButtonCallDto: CloseButtonCallDto,
  ) {
    if (!closeButtonCallDto.tableName || !closeButtonCallDto.location) {
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
    return this.buttonCallService.close(user, closeButtonCallDto, true);
  }

  @Public()
  @ApiResponse({ type: ButtonCall })
  @Post('close-from-customer')
  closeButtonCallFromCustomer(@Body() closeButtonCallDto: CloseButtonCallDto) {
    if (!closeButtonCallDto.tableName || !closeButtonCallDto.location) {
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
    return this.buttonCallService.close(null, closeButtonCallDto, true);
  }

  @Get('/average-duration')
  averageDuration(
    @Query('date') date: string,
    @Query('location') location: number,
  ) {
    return this.buttonCallService.averageButtonCallStats(date, location);
  }

  @ApiResponse({ type: ButtonCall })
  @Post('notify-cafe')
  notifyCafe(
    @ReqUser() user: User,
    @Body() closeButtonCallDto: CloseButtonCallDto,
  ) {
    if (!closeButtonCallDto.tableName || !closeButtonCallDto.location) {
      throw new HttpException('Bad Request', HttpStatus.BAD_REQUEST);
    }
    return this.buttonCallService.notifyCafe(closeButtonCallDto);
  }
}
