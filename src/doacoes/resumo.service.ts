import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TIPOS_DE_DOACAO, StatusDoacao, tipoParaBanco } from './doacoes.status';

// O hemocentro funciona no horário de Brasília (UTC-3 o ano todo, sem horário de verão desde 2019).
// O banco guarda as datas em UTC, então "hoje" precisa ser calculado a partir da meia-noite de Brasília.
const DESLOCAMENTO_MS = 3 * 60 * 60 * 1000;
const UM_DIA_MS = 24 * 60 * 60 * 1000;

// Meia-noite (horário de Brasília) de "agora" menos N dias, como instante UTC.
function inicioDoDia(agora: Date, diasAtras = 0): Date {
  const brasilia = new Date(agora.getTime() - DESLOCAMENTO_MS);
  brasilia.setUTCHours(0, 0, 0, 0);
  return new Date(brasilia.getTime() + DESLOCAMENTO_MS - diasAtras * UM_DIA_MS);
}

@Injectable()
export class ResumoService {
  constructor(private readonly prisma: PrismaService) {}

  // GET /doacoes/resumo - os números do início do painel.
  async resumo(agora: Date = new Date()) {
    const hoje = inicioDoDia(agora);
    const amanha = new Date(hoje.getTime() + UM_DIA_MS);
    const inicioDaSemana = inicioDoDia(agora, 6); // hoje + os 6 dias anteriores = 7 dias

    const [abertasHoje, aguardandoTriagem, aguardandoColeta, coletasHoje, porTipo] = await Promise.all([
      this.prisma.doacao.count({ where: { doacao_data_hora: { gte: hoje, lt: amanha } } }),
      this.prisma.doacao.count({ where: { doacao_status: StatusDoacao.AGUARDANDO_TRIAGEM } }),
      this.prisma.doacao.count({ where: { doacao_status: StatusDoacao.AGUARDANDO_COLETA } }),
      this.prisma.coleta.count({ where: { coleta_data_hora: { gte: hoje, lt: amanha } } }),
      // Doações concluídas na semana, uma contagem por tipo (sempre aparecem os 3 tipos, mesmo com 0).
      Promise.all(
        TIPOS_DE_DOACAO.map(async (tipo) => ({
          tipo,
          quantidade: await this.prisma.doacao.count({
            where: {
              doacao_status: StatusDoacao.CONCLUIDA,
              doacao_tipo: tipoParaBanco(tipo),
              doacao_data_hora: { gte: inicioDaSemana, lt: amanha },
            },
          }),
        })),
      ),
    ]);

    return {
      data: new Date(agora.getTime() - DESLOCAMENTO_MS).toISOString().slice(0, 10),
      doacoes_abertas_hoje: abertasHoje,
      aguardando_triagem: aguardandoTriagem,
      aguardando_coleta: aguardandoColeta,
      coletas_concluidas_hoje: coletasHoje,
      doacoes_da_semana: {
        total: porTipo.reduce((soma, item) => soma + item.quantidade, 0),
        por_tipo: porTipo,
      },
    };
  }
}