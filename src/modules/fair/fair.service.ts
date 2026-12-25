import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Stock } from '../accounting/stock.schema';
import { AccountingService } from '../accounting/accounting.service';
import { LocationService } from '../location/location.service';
import { MenuItem } from '../menu/item.schema';
import { MenuService } from '../menu/menu.service';
import { OrderService } from '../order/order.service';
import { User } from '../user/user.schema';
import { AppWebSocketGateway } from '../websocket/websocket.gateway';
import {
  AddFairItemsDto,
  CreateFairDto,
  FairItemDto,
  UpdateFairDto,
} from './fair.dto';
import { Fair, FairStatus } from './fair.schema';

const NEORAMA_DEPO_LOCATION = 6;
const LOCATION_NAME = { path: 'location', select: 'name' };

@Injectable()
export class FairService {
  constructor(
    @InjectModel(Fair.name) private readonly fairModel: Model<Fair>,
    private readonly locationService: LocationService,
    private readonly menuService: MenuService,
    private readonly accountingService: AccountingService,
    private readonly orderService: OrderService,
    private readonly websocketGateway: AppWebSocketGateway,
  ) {}

  findAll() {
    return this.fairModel
      .find()
      .sort({ _id: -1 })
      .populate(LOCATION_NAME)
      .exec();
  }

  async create(dto: CreateFairDto) {
    await this.assertNameIsFree(dto.name);
    const location = await this.locationService.createFairLocation(dto.name);
    const fair = await this.fairModel.create({ location: location._id });
    this.websocketGateway.emitFairChanged();
    return fair.populate(LOCATION_NAME);
  }

  // Fuarın adı lokasyonunun adıdır
  async update(user: User, id: number, { name }: UpdateFairDto) {
    const fair = await this.findFair(id);
    await this.assertNameIsFree(name, fair.location);
    await this.locationService.updateLocation(user, fair.location, { name });
    this.websocketGateway.emitFairChanged();
    return fair.populate(LOCATION_NAME);
  }

  // Satışı olan fuar silinmez, yoksa gelirdeki satışlar fuarsız kalır
  async remove(user: User, id: number) {
    const fair = await this.findFair(id);
    if (await this.orderService.hasOrderAtLocation(fair.location)) {
      throw new BadRequestException('Satışı olan fuar silinemez');
    }
    await this.returnStockToDepot(user, fair.location);
    await this.locationService.archiveFairLocation(fair.location);
    await fair.delete();
    this.websocketGateway.emitFairChanged();
    return fair;
  }

  async addItems(user: User, id: number, dto: AddFairItemsDto) {
    const fair = await this.findOngoingFair(id);
    const rows = await Promise.all(
      dto.items.map(async (row) => ({
        ...row,
        ingredients: this.getStockIngredients(
          await this.menuService.findItemById(row.item),
        ),
      })),
    );
    await this.assertDepotHasStock(rows);

    // Her satır taşındıkça kaydedilir; yarıda hata olursa taşınanlar fuarda görünür
    try {
      for (const { ingredients, ...row } of rows) {
        for (const ingredient of ingredients) {
          await this.accountingService.stockTransfer(
            user,
            NEORAMA_DEPO_LOCATION,
            fair.location,
            ingredient.product,
            ingredient.quantity * row.quantity,
          );
        }
        await this.saveItem(fair, row);
      }
    } finally {
      this.websocketGateway.emitFairChanged();
    }
    return fair;
  }

  // Kalan stok depoya döner; fuar ve satışları kayıtlı kalır. Ödenmemiş satış
  // sonradan iptal edilirse stoğu kapanmış lokasyona döneceği için önce kapatılır
  async finish(user: User, id: number) {
    const fair = await this.findOngoingFair(id);
    if (await this.orderService.hasUnpaidOrderAtLocation(fair.location)) {
      throw new BadRequestException(
        'Ödemesi alınmamış satış varken fuar bitirilemez',
      );
    }
    await this.returnStockToDepot(user, fair.location);
    await this.locationService.archiveFairLocation(fair.location);
    fair.status = FairStatus.FINISHED;
    await fair.save();
    this.websocketGateway.emitFairChanged();
    return fair;
  }

  private async assertNameIsFree(name: string, exceptLocation?: number) {
    if (await this.locationService.isNameInUse(name, exceptLocation)) {
      throw new BadRequestException('Bu isimde bir lokasyon zaten var');
    }
  }

  private async returnStockToDepot(user: User, location: number) {
    const stocks: Stock[] = await this.accountingService.findAllStocks();
    for (const stock of stocks) {
      if (stock.location !== location || stock.quantity <= 0) continue;
      await this.accountingService.stockTransfer(
        user,
        location,
        NEORAMA_DEPO_LOCATION,
        stock.product as unknown as string,
        stock.quantity,
      );
    }
  }

  private async findFair(id: number) {
    const fair = await this.fairModel.findById(id).exec();
    if (!fair) {
      throw new NotFoundException('Fuar bulunamadı');
    }
    return fair;
  }

  private async findOngoingFair(id: number) {
    const fair = await this.findFair(id);
    if (fair.status === FairStatus.FINISHED) {
      throw new BadRequestException('Bu fuar bitirilmiş');
    }
    return fair;
  }

  // Satışta düşülecek ürünler neyse fuara da onlar taşınır
  private getStockIngredients(item: MenuItem | null) {
    if (!item) {
      throw new NotFoundException('Ürün bulunamadı');
    }
    const ingredients = item.itemProduction.filter(
      (ingredient) => ingredient.isDecrementStock,
    );
    if (!ingredients.length) {
      throw new BadRequestException(`${item.name} için stok takibi yok`);
    }
    return ingredients.map(({ product, quantity }) => ({
      name: item.name,
      product,
      quantity,
    }));
  }

  private async assertDepotHasStock(
    rows: {
      quantity: number;
      ingredients: { name: string; product: string; quantity: number }[];
    }[],
  ) {
    const stocks: Stock[] = await this.accountingService.findAllStocks();
    const remaining = new Map(
      stocks
        .filter((stock) => stock.location === NEORAMA_DEPO_LOCATION)
        .map((stock) => [stock.product as unknown as string, stock.quantity]),
    );
    const missing = new Set<string>();
    for (const row of rows) {
      for (const { name, product, quantity } of row.ingredients) {
        const left = (remaining.get(product) ?? 0) - quantity * row.quantity;
        remaining.set(product, left);
        if (left < 0) missing.add(name);
      }
    }
    if (missing.size) {
      throw new BadRequestException(
        `Neorama Depo'da yeterli stok yok: ${[...missing].join(', ')}`,
      );
    }
  }

  // Ürün fuarda varsa adet eklenir, fiyat son girilen olur
  private async saveItem(fair: Fair, { item, price, quantity }: FairItemDto) {
    const existing = fair.items.find((fairItem) => fairItem.item === item);
    if (existing) {
      existing.price = price;
      existing.quantity += quantity;
      fair.markModified('items');
    } else {
      fair.items.push({ item, price, quantity });
    }
    await fair.save();
  }
}
