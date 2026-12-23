import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import { UpdateQuery } from 'mongoose';
import { Public } from '../auth/public.decorator';
import { GameDto, ManualGameDto } from './game.dto';
import { Game } from './game.schema';
import { GameService } from './game.service';
import { RequestGameDto } from './requested-game.dto';
import { RequestedGame } from './requested-game.schema';

@Controller('games')
export class GameController {
  constructor(private readonly gameService: GameService) {}

  // How many copies of the game the cafe has, which tables play them now
  // and how many are free.
  @Get('/:id/whereabouts')
  async getWhereabouts(
    @Param('id') id: number,
    @Query('location') location: number,
  ) {
    return this.gameService.getWhereabouts(Number(id), Number(location));
  }

  @Get('/details/:id')
  async getDetails(@Param('id') id: number) {
    return this.gameService.getGameDetails(id);
  }

  @Public()
  @Get('/bgg')
  async getBggGamesOnly() {
    return this.gameService.getBggGamesOnly();
  }

  @Get('/requested')
  async getRequestedGames(@Query('status') status?: string) {
    return this.gameService.getRequestedGames(status);
  }

  @Post('/requested/adjust-statuses')
  async adjustRequestedGameStatuses() {
    return this.gameService.adjustRequestedGameStatuses();
  }

  @Public()
  @Post('/requested')
  async requestGame(@Body() requestGameDto: RequestGameDto) {
    return this.gameService.requestGame(requestGameDto);
  }

  @Patch('/requested/:id')
  async updateRequestedGame(
    @Param('id') id: string,
    @Body() updates: UpdateQuery<RequestedGame>,
  ) {
    return this.gameService.updateRequestedGame(id, updates);
  }

  @Public()
  @Get('/minimal')
  async getGamesMinimal() {
    return this.gameService.getGamesMinimal();
  }

  @Get('/sorted-by-gameplay-count')
  async findAllGamesSortedByGameplayCount(
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.gameService.findAllGamesSortedByGameplayCount(
      startDate,
      endDate,
    );
  }

  @Public()
  @Get()
  async getGames() {
    return this.gameService.getGames();
  }

  @Post('/manual')
  async addManualGame(@Body() game: ManualGameDto) {
    return this.gameService.addManualGame(game);
  }

  @Post()
  async addGame(@Body() game: GameDto) {
    return this.gameService.addGameByDetails(game);
  }

  @Patch('/:id')
  async updateGame(
    @Param('id') id: number,
    @Body() updates: UpdateQuery<Game>,
  ) {
    return this.gameService.update(id, updates);
  }

  @Delete('/:id')
  async deleteGame(@Param('id') id: number) {
    return this.gameService.remove(id);
  }

  @Get('/migrate')
  async migrateGames() {
    return this.gameService.migrateGames();
  }
}
