import { Injectable, Logger } from '@nestjs/common';

export interface BolsaColetada {
  doacao_id: number;
  codigo_bolsa: string;
  tipo_sanguineo: string | null;
  fator_rh: string | null;
  volume_ml: number;
}

// Ponto único de saída dos eventos do MS1 para o resto do sistema.
// TODO (bônus, RabbitMQ): trocar o corpo de publicarBolsaColetada por uma publicação de verdade
// na fila "bolsa.coletada" (com tipo sanguíneo e volume), que o MS2 (Estoque) consome.
// Hoje só registra no log, para o fluxo da coleta já funcionar sem depender da fila.
@Injectable()
export class EventosService {
  private readonly logger = new Logger(EventosService.name);

  publicarBolsaColetada(evento: BolsaColetada): void {
    this.logger.log(`bolsa.coletada ${JSON.stringify(evento)}`);
  }
}