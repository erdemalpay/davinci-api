import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { pick } from 'lodash';
import { Model } from 'mongoose';
import { cafeStartOfToday, cafeToday } from 'src/utils/cafeTime';
import { CustomerAccount } from '../customer-account/customer-account.schema';
import { CustomerAccountService } from '../customer-account/customer-account.service';
import { MenuCategory } from '../menu/category.schema';
import { MenuItem } from '../menu/item.schema';
import { Kitchen } from '../menu/kitchen.schema';
import { MenuService } from '../menu/menu.service';
import { CreateOrderDto, OrderStatus } from '../order/order.dto';
import { Order } from '../order/order.schema';
import { OrderService } from '../order/order.service';
import { PanelControlService } from '../panelControl/panelControl.service';
import { TableTypes } from '../table/table.dto';
import { Table } from '../table/table.schema';
import { TableService } from '../table/table.service';
import { User } from '../user/user.schema';
import { UserService } from '../user/user.service';
import {
  CreateCustomerOrderDto,
  CustomerOrderLineDto,
} from './customer-order.dto';
import { CustomerOrderRequest } from './customer-order.schema';
import { parseTableCode } from './table-code';

// Online siparişler gibi müşteri siparişleri de panelde bu kullanıcıya yazılır.
const SYSTEM_USER = 'dv';

export interface CustomerTableView {
  id: number;
  name: string;
  isActivity: boolean;
  // Bugün daha önce yazdığı oyuncu numarası.
  player?: string;
}

export interface CustomerOrderView {
  id: number;
  name: string;
  quantity: number;
  price: number;
  note?: string;
  player?: string;
  status: string;
  createdAt: Date;
}

@Injectable()
export class CustomerOrderService {
  private readonly logger = new Logger(CustomerOrderService.name);

  constructor(
    @InjectModel(CustomerOrderRequest.name)
    private readonly requestModel: Model<CustomerOrderRequest>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<Order>,
    private readonly accountService: CustomerAccountService,
    private readonly menuService: MenuService,
    private readonly orderService: OrderService,
    private readonly panelControlService: PanelControlService,
    private readonly tableService: TableService,
    private readonly userService: UserService,
  ) {}

  async isOpen(): Promise<boolean> {
    const settings = await this.panelControlService.findPanelSettings();
    return Boolean(settings?.isAppOrderingEnabled);
  }

  async findTable(
    customer: CustomerAccount,
    code: string,
  ): Promise<CustomerTableView> {
    const { table, name } = await this.findOpenTable(code);
    const isActivity = table.type === TableTypes.ACTIVITY;
    return {
      id: table._id,
      name,
      isActivity,
      player: isActivity
        ? this.accountService.todaysActivityPlayer(customer)
        : undefined,
    };
  }

  async create(customer: CustomerAccount, dto: CreateCustomerOrderDto) {
    if (!(await this.isOpen())) {
      throw new ForbiddenException(
        'Şu an uygulamadan sipariş alamıyoruz. Servise seslenebilirsin.',
      );
    }
    if (customer.isOrderingBlocked) {
      throw new ForbiddenException(
        'Uygulamadan sipariş veremiyorsun. Servise seslenebilirsin.',
      );
    }
    const { table, name } = await this.findOpenTable(dto.code);
    if (table._id !== dto.table) {
      throw new ConflictException(
        'Masan değişmiş görünüyor. Karekodu yeniden okut.',
      );
    }
    const isActivity = table.type === TableTypes.ACTIVITY;
    // "07" ile "7" kasada ayrı oyuncu görünmesin.
    const player = isActivity ? String(Number(dto.player ?? 0)) : undefined;
    if (player === '0') {
      throw new BadRequestException('Oyuncu numaranı yaz.');
    }

    const orders = await this.buildOrders(dto.lines, table.location);
    const user = await this.userService.findByIdWithoutPopulate(SYSTEM_USER);
    if (!user) {
      throw new InternalServerErrorException('Sipariş alınamadı.');
    }

    // Kullanıcı canlı bildirimle de yayıldığı için yalnızca gerekli alanlar.
    const creator = pick(user, ['_id', 'name', 'role']) as User;

    const requestId = `${customer._id}:${dto.requestId}`;
    if (!(await this.claimRequest(requestId))) {
      return { status: 'received' };
    }
    const startedAt = new Date();
    try {
      await this.orderService.createMultipleOrder(
        creator,
        orders.map((order) => ({
          ...order,
          customerAccount: customer._id,
          customerName: shortName(customer),
          ...(isActivity && {
            activityTableName: name,
            activityPlayer: player,
          }),
        })),
        table,
      );
    } catch (error) {
      this.logger.error(`Customer order failed (table ${table._id})`, error);
      const saved = await this.orderModel.countDocuments({
        customerAccount: customer._id,
        createdAt: { $gte: startedAt },
      });
      if (saved > 0) {
        throw new ConflictException(
          'Siparişinin bir kısmı alınamamış olabilir. Siparişlerine bak ya da servise sor.',
        );
      }
      await this.requestModel.deleteOne({ _id: requestId });
      throw new InternalServerErrorException('Sipariş alınamadı.');
    }
    if (isActivity) {
      await this.accountService
        .rememberActivityPlayer(customer._id, player)
        .catch((error) => this.logger.error('Player number not saved', error));
    }
    return { status: 'received' };
  }

  async findToday(customerId: number): Promise<CustomerOrderView[]> {
    const orders = await this.orderModel
      .find({
        customerAccount: customerId,
        createdAt: { $gte: cafeStartOfToday() },
      })
      .sort({ createdAt: -1, _id: -1 })
      .populate<{ item: Pick<MenuItem, 'name'> }>('item', 'name')
      .lean();
    return orders.map((order) => ({
      id: order._id,
      name: order.item?.name ?? '',
      quantity: order.quantity,
      price: order.unitPrice,
      note: order.note,
      player: order.activityPlayer,
      status: order.status,
      createdAt: order.createdAt,
    }));
  }

  private async findOpenTable(
    code: string,
  ): Promise<{ table: Table; name: string }> {
    const parsed = parseTableCode(code);
    if (!parsed) {
      throw new BadRequestException('Bu bir masa karekodu değil.');
    }
    // Birleşen ve etkinlik masalarında masanın adı "tables" içinde durur.
    const table = await this.tableService.findOpenTableByName(
      parsed.location,
      cafeToday(),
      parsed.tableName,
    );
    if (!table) {
      throw new NotFoundException(
        `Masa ${parsed.tableName} henüz açılmamış. Servise haber ver, açınca sipariş verebilirsin.`,
      );
    }
    return { table, name: parsed.tableName };
  }

  private async buildOrders(
    lines: CustomerOrderLineDto[],
    location: number,
  ): Promise<CreateOrderDto[]> {
    const kitchens = (await this.menuService.findAllKitchens()) as Kitchen[];
    return Promise.all(
      lines.map(async ({ item: itemId, quantity, price, note }) => {
        const item = await this.menuService.findItemById(itemId);
        const category =
          item &&
          (await this.menuService.findCategoryById(item.category as number));
        if (!item || !category || !isOrderable(item, category, location)) {
          throw new ConflictException(
            `${
              item?.name ?? 'Bir ürün'
            } şu an sipariş edilemiyor. Sepetinden çıkarıp tekrar dene.`,
          );
        }
        if (item.price !== price) {
          throw new ConflictException(
            `${item.name} fiyatı değişti. Menüyü yenileyip tekrar dene.`,
          );
        }
        const kitchen = kitchens.find((k) => k._id === category.kitchen);
        return {
          item: item._id,
          quantity,
          note: note || undefined,
          unitPrice: item.price,
          paidQuantity: 0,
          location,
          stockLocation: location,
          kitchen: category.kitchen,
          status: initialStatus(item, kitchen),
        };
      }),
    );
  }

  private async claimRequest(id: string): Promise<boolean> {
    try {
      await this.requestModel.create({ _id: id, createdAt: new Date() });
      return true;
    } catch (error) {
      if ((error as { code?: number })?.code === 11000) return false;
      throw error;
    }
  }
}

// Siparişler canlı bildirimle herkese açık sayfalara da gittiği için soyadın
// yalnızca ilk harfi yazılır: "Ayşe D."
const shortName = ({ name, surname }: CustomerAccount) =>
  `${name} ${[...surname][0]}.`;

// Kendiliğinden servis edilen (giriş ücreti) ve online satılan (oyun,
// aksesuar) kategoriler masaya sipariş edilmez.
function isOrderable(
  item: MenuItem,
  category: MenuCategory,
  location: number,
): boolean {
  return (
    item.shownInMenu &&
    item.price > 0 &&
    item.locations.includes(location) &&
    category.active &&
    !category.isDeleted &&
    !category.isAutoServed &&
    !category.isOnlineOrder &&
    category.locations.includes(location)
  );
}

// Garson panelden girdiğinde hazır sayılan ürünü masaya yine biri götürmeli,
// bu yüzden burada "servis edildi" ile başlamaz.
function initialStatus(item: MenuItem, kitchen?: Kitchen): OrderStatus {
  if (item.isAutoServed || item.isAutoPrepared) return OrderStatus.READYTOSERVE;
  return kitchen?.isConfirmationRequired
    ? OrderStatus.CONFIRMATIONREQ
    : OrderStatus.PENDING;
}
