import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PaginacaoQueryDto } from '../common/dto/paginacao-query.dto';

const DOADOR_ATIVO = 1;
const NAO_LIDA = 0;
const LIDA = 1;

@Injectable()
export class NotificacoesService {
  constructor(private readonly prisma: PrismaService) {}

  // GET /doadores/me/notificacoes - os avisos de quem está logado, do mais novo para o mais antigo.
  async listar(usuarioId: number, { page, limit }: PaginacaoQueryDto) {
    const doador = await this.buscarDoador(usuarioId);
    const where = { doador_id: doador.doador_id };

    const [total, naoLidas, avisos] = await Promise.all([
      this.prisma.notificacao.count({ where }),
      this.prisma.notificacao.count({ where: { ...where, notificacao_lida: NAO_LIDA } }),
      this.prisma.notificacao.findMany({
        where,
        orderBy: [{ notificacao_data_envio: 'desc' }, { notificacao_id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      data: avisos.map((aviso) => this.formatar(aviso)),
      meta: { total, nao_lidas: naoLidas, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  // PATCH /doadores/me/notificacoes/:id/lida - marca como lida. Pode repetir sem problema.
  async marcarComoLida(usuarioId: number, notificacaoId: number) {
    const doador = await this.buscarDoador(usuarioId);

    // O doador_id na condição garante que ninguém marca o aviso de outra pessoa.
    const mudou = await this.prisma.notificacao.updateMany({
      where: { notificacao_id: notificacaoId, doador_id: doador.doador_id },
      data: { notificacao_lida: LIDA },
    });
    if (mudou.count === 0) throw new NotFoundException(`Aviso ${notificacaoId} não encontrado.`);

    const aviso = await this.prisma.notificacao.findUnique({ where: { notificacao_id: notificacaoId } });
    if (!aviso) throw new NotFoundException(`Aviso ${notificacaoId} não encontrado.`);
    return this.formatar(aviso);
  }

  private async buscarDoador(usuarioId: number) {
    const doador = await this.prisma.doador.findFirst({ where: { usuario_id: usuarioId, doador_status: DOADOR_ATIVO } });
    if (!doador) throw new NotFoundException('Você ainda não tem cadastro de doador.');
    return doador;
  }

  private formatar(aviso: {
    notificacao_id: number;
    notificacao_titulo: string;
    notificacao_mensagem: string;
    notificacao_data_envio: Date;
    notificacao_lida: number;
  }) {
    return {
      notificacao_id: aviso.notificacao_id,
      notificacao_titulo: aviso.notificacao_titulo,
      notificacao_mensagem: aviso.notificacao_mensagem,
      notificacao_data_envio: aviso.notificacao_data_envio,
      notificacao_lida: aviso.notificacao_lida === LIDA,
    };
  }
}