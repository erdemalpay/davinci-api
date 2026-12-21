import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CustomerAccountModule } from '../customer-account/customer-account.module';
import { MenuModule } from '../menu/menu.module';
import { OrderModule } from '../order/order.module';
import { PanelControlModule } from '../panelControl/panelControl.module';
import { TableModule } from '../table/table.module';
import { UserModule } from '../user/user.module';
import { CustomerOrderController } from './customer-order.controller';
import {
  CustomerOrderRequest,
  CustomerOrderRequestSchema,
} from './customer-order.schema';
import { CustomerOrderService } from './customer-order.service';

@Module({
  imports: [
    MongooseModule.forFeatureAsync([
      {
        name: CustomerOrderRequest.name,
        useFactory: () => CustomerOrderRequestSchema,
      },
    ]),
    CustomerAccountModule,
    MenuModule,
    OrderModule,
    PanelControlModule,
    TableModule,
    UserModule,
  ],
  controllers: [CustomerOrderController],
  providers: [CustomerOrderService],
})
export class CustomerOrderModule {}
