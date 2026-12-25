import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { AccountingModule } from '../accounting/accounting.module';
import { LocationModule } from '../location/location.module';
import { LockModule } from '../lock/lock.module';
import { MenuModule } from '../menu/menu.module';
import { OrderModule } from '../order/order.module';
import { WebSocketModule } from '../websocket/websocket.module';
import { FairController } from './fair.controller';
import { Fair, FairSchema } from './fair.schema';
import { FairService } from './fair.service';

const mongooseModule = MongooseModule.forFeatureAsync([
  createAutoIncrementConfig(Fair.name, FairSchema),
]);

@Module({
  imports: [
    mongooseModule,
    WebSocketModule,
    LockModule,
    LocationModule,
    MenuModule,
    AccountingModule,
    OrderModule,
  ],
  controllers: [FairController],
  providers: [FairService],
})
export class FairModule {}
