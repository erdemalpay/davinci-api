import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { BackInStockModule } from '../back-in-stock/back-in-stock.module';
import { Gameplay, GameplaySchema } from '../gameplay/gameplay.schema';
import {
  InventoryBox,
  InventoryBoxSchema,
  InventoryLocation,
  InventoryLocationSchema,
} from '../inventory/inventory.schema';
import { RedisModule } from '../redis/redis.module';
import { Table, TableSchema } from '../table/table.schema';
import { User, UserSchema } from '../user/user.schema';
import { WebSocketModule } from '../websocket/websocket.module';
import { BggGameSchema } from './bgg-game.schema';
import { GameController } from './game.controller';
import { Game, GameSchema } from './game.schema';
import { GameService } from './game.service';
import { RequestedGame, RequestedGameSchema } from './requested-game.schema';

const mongooseModule = MongooseModule.forFeatureAsync([
  { name: Game.name, useFactory: () => GameSchema },
  createAutoIncrementConfig(Gameplay.name, GameplaySchema),
  { name: 'BggGame', useFactory: () => BggGameSchema },
  { name: RequestedGame.name, useFactory: () => RequestedGameSchema },
  { name: User.name, useFactory: () => UserSchema },
  createAutoIncrementConfig(Table.name, TableSchema),
  { name: InventoryBox.name, useFactory: () => InventoryBoxSchema },
  createAutoIncrementConfig(InventoryLocation.name, InventoryLocationSchema),
]);

@Module({
  imports: [
    WebSocketModule,
    RedisModule,
    mongooseModule,
    forwardRef(() => BackInStockModule),
  ],
  providers: [GameService],
  controllers: [GameController],
  exports: [mongooseModule, GameService],
})
export class GameModule {}
