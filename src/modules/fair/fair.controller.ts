import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import { LockInterceptor } from '../lock/lock.interceptor';
import { RaceConditionLockDecorator } from '../lock/race-condition-lock.decorator';
import { RedisKeys } from '../redis/redis.dto';
import { ReqUser } from '../user/user.decorator';
import { User } from '../user/user.schema';
import { AddFairItemsDto, CreateFairDto, UpdateFairDto } from './fair.dto';
import { FairService } from './fair.service';

@Controller('/fairs')
export class FairController {
  constructor(private readonly fairService: FairService) {}

  @Get()
  findAll() {
    return this.fairService.findAll();
  }

  @Post()
  create(@Body() dto: CreateFairDto) {
    return this.fairService.create(dto);
  }

  // Çift tıklamada stok iki kez taşınmasın; fuarı bitirme ile aynı kilidi kullanır
  @Post('/:id/items')
  @UseInterceptors(LockInterceptor)
  @RaceConditionLockDecorator({
    key: (req) => `${RedisKeys.FairLock}:${req.params.id}`,
    ttlSeconds: 30,
  })
  addItems(
    @ReqUser() user: User,
    @Param('id') id: number,
    @Body() dto: AddFairItemsDto,
  ) {
    return this.fairService.addItems(user, id, dto);
  }

  @Post('/:id/finish')
  @UseInterceptors(LockInterceptor)
  @RaceConditionLockDecorator({
    key: (req) => `${RedisKeys.FairLock}:${req.params.id}`,
    ttlSeconds: 30,
  })
  finish(@ReqUser() user: User, @Param('id') id: number) {
    return this.fairService.finish(user, id);
  }

  @Patch('/:id')
  update(
    @ReqUser() user: User,
    @Param('id') id: number,
    @Body() dto: UpdateFairDto,
  ) {
    return this.fairService.update(user, id, dto);
  }

  @Delete('/:id')
  @UseInterceptors(LockInterceptor)
  @RaceConditionLockDecorator({
    key: (req) => `${RedisKeys.FairLock}:${req.params.id}`,
    ttlSeconds: 30,
  })
  remove(@ReqUser() user: User, @Param('id') id: number) {
    return this.fairService.remove(user, id);
  }
}
