import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { connect } from 'amqplib';
import type { Channel, ChannelModel } from 'amqplib';

export interface BolsaColetada {
  doacao_id: number;
  codigo_bolsa: string;
  tipo_sanguineo: string | null;
  fator_rh: string | null;
  volume_ml: number;
}

// Nome da fila que o MS2 (Estoque) deve consumir.
export const FILA_BOLSA_COLETADA = 'bolsa.coletada';

// Quanto esperamos pelo RabbitMQ ao conectar. Passou disso, desistimos (a coleta já está salva).
const TEMPO_PARA_CONECTAR_MS = 3000;

// Ponto único de saída dos eventos do MS1 para o resto do sistema.
//
// Como funciona:
//  - Sempre registra o evento no log.
//  - Se a variável RABBITMQ_URL existir (formato amqp://usuario:senha@host:5672), também publica
//    uma mensagem na fila "bolsa.coletada", durável e persistente, com o corpo em JSON.
//  - Se a variável não existir, ou o RabbitMQ estiver fora do ar, só o log acontece. A publicação
//    nunca atrasa nem desfaz uma coleta: ela roda em segundo plano e os erros só vão para o log.
@Injectable()
export class EventosService implements OnModuleDestroy {
  private readonly logger = new Logger(EventosService.name);
  private conexao?: ChannelModel;
  private canal?: Channel;
  private conectando?: Promise<Channel>;

  constructor(private readonly config: ConfigService) {}

  publicarBolsaColetada(evento: BolsaColetada): void {
    this.logger.log(`${FILA_BOLSA_COLETADA} ${JSON.stringify(evento)}`);

    const url = this.config.get<string>('RABBITMQ_URL');
    if (!url) return;

    // Segundo plano de propósito: quem chamou não espera o RabbitMQ.
    void this.enviar(url, evento).catch((erro: unknown) => {
      this.logger.error(`Não foi possível publicar ${FILA_BOLSA_COLETADA}: ${erro instanceof Error ? erro.message : String(erro)}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.conexao?.close();
    } catch {
      // já estava fechada
    }
  }

  private async enviar(url: string, evento: BolsaColetada): Promise<void> {
    if (!/^amqps?:\/\//.test(url)) {
      // Erro comum: faltar o "amqp://" ou usar a porta 15672 (que é o painel web). A porta de mensagens é a 5672.
      throw new Error('RABBITMQ_URL inválida. Use amqp://usuario:senha@host:5672 (a porta 15672 é só o painel web).');
    }
    const canal = await this.obterCanal(url);
    canal.sendToQueue(FILA_BOLSA_COLETADA, Buffer.from(JSON.stringify(evento)), {
      persistent: true,
      contentType: 'application/json',
    });
  }

  // Reaproveita a conexão aberta. Se várias coletas chegarem juntas, todas esperam a mesma conexão.
  private obterCanal(url: string): Promise<Channel> {
    if (this.canal) return Promise.resolve(this.canal);
    this.conectando ??= this.abrirCanal(url)
      .then((canal) => {
        this.canal = canal;
        return canal;
      })
      .finally(() => {
        this.conectando = undefined;
      });
    return this.conectando;
  }

  // Separado em um método só para os testes poderem trocar por um canal de mentira.
  protected async abrirCanal(url: string): Promise<Channel> {
    const conexao = await connect(url, { timeout: TEMPO_PARA_CONECTAR_MS });
    const esquecer = () => {
      this.canal = undefined;
      this.conexao = undefined;
    };
    conexao.on('close', esquecer);
    conexao.on('error', (erro: Error) => this.logger.error(`RabbitMQ: ${erro.message}`));

    try {
      const canal = await conexao.createChannel();
      await canal.assertQueue(FILA_BOLSA_COLETADA, { durable: true });
      this.conexao = conexao;
      return canal;
    } catch (erro) {
      await conexao.close().catch(() => undefined);
      throw erro;
    }
  }
}