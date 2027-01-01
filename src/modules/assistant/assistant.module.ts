import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { ButtonCallModule } from '../buttonCall/buttonCall.module';
import { CustomerPopupModule } from '../customer-popup/customer-popup.module';
import { GameModule } from '../game/game.module';
import { MenuModule } from '../menu/menu.module';
import { PanelControlModule } from '../panelControl/panelControl.module';
import { RedisModule } from '../redis/redis.module';
import { ShopifyModule } from '../shopify/shopify.module';
import { AssistantGuardService } from './assistant-guard.service';
import { AnthropicAssistantLlm, ASSISTANT_LLM } from './assistant-llm.client';
import { AssistantLog, AssistantLogSchema } from './assistant-log.schema';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { CafeMenuService } from './cafe-menu.service';
import { GameCatalogService } from './game-catalog.service';
import { GameRulesService } from './game-rules.service';

const mongooseModule = MongooseModule.forFeatureAsync([
  createAutoIncrementConfig(AssistantLog.name, AssistantLogSchema),
]);

@Module({
  imports: [
    mongooseModule,
    RedisModule,
    GameModule,
    CustomerPopupModule,
    forwardRef(() => MenuModule),
    PanelControlModule,
    forwardRef(() => ShopifyModule),
    ButtonCallModule,
  ],
  controllers: [AssistantController],
  providers: [
    AssistantService,
    GameCatalogService,
    GameRulesService,
    CafeMenuService,
    AssistantGuardService,
    { provide: ASSISTANT_LLM, useClass: AnthropicAssistantLlm },
  ],
  exports: [AssistantService],
})
export class AssistantModule {}
