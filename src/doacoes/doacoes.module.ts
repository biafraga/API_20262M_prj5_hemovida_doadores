import { Module } from '@nestjs/common';
import { DoacoesController, HistoricoDoadorController, TriagemController } from './doacoes.controller';
import { DoacoesService } from './doacoes.service';
import { EventosService } from './eventos.service';
import { ResumoService } from './resumo.service';

@Module({
  controllers: [DoacoesController, TriagemController, HistoricoDoadorController],
  providers: [DoacoesService, EventosService, ResumoService],
})
export class DoacoesModule {}