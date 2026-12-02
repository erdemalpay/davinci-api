import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { assertCanSeeProductCosts } from '../accounting/productCostVisibility';
import { ReqUser } from '../user/user.decorator';
import { User } from '../user/user.schema';
import {
  AnomalyQueryDto,
  RunAnomaliesDto,
  UpdateAnomalyDto,
} from './anomaly.dto';
import { AnomalyService } from './anomaly.service';

@ApiTags('Anomaly')
@Controller('anomalies')
export class AnomalyController {
  constructor(private readonly anomalyService: AnomalyService) {}

  // Stock anomalies carry stock values (quantity × unit cost): managers only.
  @Get()
  find(@ReqUser() user: User, @Query() query: AnomalyQueryDto) {
    assertCanSeeProductCosts(user);
    return this.anomalyService.find(query);
  }

  // Checks a day again (e.g. after fixing a record).
  @Post('run')
  run(@Body() dto: RunAnomaliesDto) {
    return this.anomalyService.run(dto.date);
  }

  @Patch(':id')
  update(
    @ReqUser() user: User,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateAnomalyDto,
  ) {
    return this.anomalyService.update(id, dto, user);
  }
}
