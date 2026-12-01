import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConfigService } from '@nestjs/config';
import type { Channel } from 'amqplib';
import { BolsaColetada, EventosService, FILA_BOLSA_COLETADA } from '../src/doacoes/eventos.service';

const evento: BolsaColetada = { doacao_id: 7, codigo_bolsa: 'HV-7', tipo_sanguineo: 'O', fator_rh: 'POSITIVO', volume_ml: 450 };
const configCom = (valores: Record<string, string>) => ({ get: (chave: string) => valores[chave] }) as unknown as ConfigService;
const esperarSegundoPlano = () => new Promise((resolver) => setImmediate(resolver));

// Troca a conexão de verdade por um canal de mentira que só anota o que recebeu.
class EventosDeTeste extends EventosService {
  aberturas = 0;
  filasDeclaradas: { fila: string; opcoes: unknown }[] = [];
  mensagens: { fila: string; corpo: unknown; opcoes: unknown }[] = [];
  falharAoAbrir = false;

  protected override async abrirCanal(): Promise<Channel> {
    this.aberturas++;
    if (this.falharAoAbrir) throw new Error('RabbitMQ fora do ar');
    return {
      assertQueue: async (fila: string, opcoes: unknown) => this.filasDeclaradas.push({ fila, opcoes }),
      sendToQueue: (fila: string, conteudo: Buffer, opcoes: unknown) => {
        this.mensagens.push({ fila, corpo: JSON.parse(conteudo.toString()), opcoes });
        return true;
      },
    } as unknown as Channel;
  }
}

describe('EventosService (bolsa.coletada)', () => {
  it('sem RABBITMQ_URL: só registra no log e não tenta conectar', async () => {
    const servico = new EventosDeTeste(configCom({}));
    servico.publicarBolsaColetada(evento);
    await esperarSegundoPlano();
    assert.equal(servico.aberturas, 0);
    assert.equal(servico.mensagens.length, 0);
  });

  it('com RABBITMQ_URL: publica o evento em JSON na fila persistente', async () => {
    const servico = new EventosDeTeste(configCom({ RABBITMQ_URL: 'amqp://u:s@localhost:5672' }));
    servico.publicarBolsaColetada(evento);
    await esperarSegundoPlano();
    assert.deepEqual(servico.mensagens, [{ fila: FILA_BOLSA_COLETADA, corpo: evento, opcoes: { persistent: true, contentType: 'application/json' } }]);
  });

  it('reaproveita a conexão: duas coletas seguidas abrem só uma conexão', async () => {
    const servico = new EventosDeTeste(configCom({ RABBITMQ_URL: 'amqp://u:s@localhost:5672' }));
    servico.publicarBolsaColetada(evento);
    servico.publicarBolsaColetada({ ...evento, doacao_id: 8 });
    await esperarSegundoPlano();
    await esperarSegundoPlano();
    assert.equal(servico.aberturas, 1);
    assert.equal(servico.mensagens.length, 2);
  });

  it('RabbitMQ fora do ar: não lança erro para quem chamou (a coleta continua salva)', async () => {
    const servico = new EventosDeTeste(configCom({ RABBITMQ_URL: 'amqp://u:s@localhost:5672' }));
    servico.falharAoAbrir = true;
    assert.doesNotThrow(() => servico.publicarBolsaColetada(evento));
    await esperarSegundoPlano();
    assert.equal(servico.mensagens.length, 0);
  });

  it('URL no formato errado (sem amqp:// e porta do painel): não conecta e não lança erro', async () => {
    const servico = new EventosDeTeste(configCom({ RABBITMQ_URL: '10.136.38.50:15672' }));
    assert.doesNotThrow(() => servico.publicarBolsaColetada(evento));
    await esperarSegundoPlano();
    assert.equal(servico.aberturas, 0);
  });
});