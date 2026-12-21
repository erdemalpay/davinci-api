import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { createAutoIncrementConfig } from 'src/lib/autoIncrement';
import { OrderModule } from '../order/order.module';
import { RedisModule } from '../redis/redis.module';
import { CustomerAccountController } from './customer-account.controller';
import {
  CustomerAccount,
  CustomerAccountSchema,
  CustomerLoginCode,
  CustomerLoginCodeSchema,
  CustomerSession,
  CustomerSessionSchema,
} from './customer-account.schema';
import { CustomerAccountService } from './customer-account.service';
import { LoginCodeSender } from './login-code-sender.service';

@Module({
  imports: [
    MongooseModule.forFeatureAsync([
      createAutoIncrementConfig(CustomerAccount.name, CustomerAccountSchema),
      createAutoIncrementConfig(CustomerSession.name, CustomerSessionSchema),
      {
        name: CustomerLoginCode.name,
        useFactory: () => CustomerLoginCodeSchema,
      },
    ]),
    OrderModule,
    RedisModule,
  ],
  controllers: [CustomerAccountController],
  providers: [CustomerAccountService, LoginCodeSender],
  exports: [CustomerAccountService],
})
export class CustomerAccountModule {}
