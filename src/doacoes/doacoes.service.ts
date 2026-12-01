import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Perfil, UsuarioAutenticado } from '../auth/tipos/usuario-autenticado';
import { PaginacaoQueryDto } from '../common/dto/paginacao-query.dto';
import { PERFIS_CONSULTA } from '../doadores/doadores.perfis';
import { CreateDoacaoDto } from './dto/create-doacao.dto';
import { ListarDoacoesQueryDto } from './dto/listar-doacoes-query.dto';
import { RegistrarColetaDto } from './dto/registrar-coleta.dto';
import { RegistrarTriagemDto } from './dto/registrar-triagem.dto';
import { DESCRICAO_DO_STATUS, STATUS_EM_ANDAMENTO, StatusDoacao, nomeDoStatus, tipoParaApi, tipoParaBanco, } from './doacoes.status';
import { avisoColetaConcluida, avisoTriagemInapta } from '../notificacoes/notificacoes.mensagens';
import type { TextoDeAviso } from '../notificacoes/notificacoes.mensagens';
import { EventosService } from './eventos.service';
import { avaliarTriagem } from './triagem.regras';

// doador_status e triagem_status/coleta_status são INT no banco. Nossa convenção:
const DOADOR_ATIVO = 1;
const TRIAGEM_APTA = 1;
const TRIAGEM_INAPTA = 0;
const COLETA_FEITA = 1;
const RESPOSTA_ATIVA = 1;

// Só o que a fila precisa saber do doador (sem telefone, e-mail ou endereço).
const DADOS_DO_DOADOR = {
  doador_id: true,
  doador_nome: true,
  doador_cpf: true,
  doador_data_nascimento: true,
  doador_genero: true,
  doador_tipo_sanguineo: true,
  doador_fator_rh: true,
} as const;

// RN03: intervalo legal entre doações. Homens 60 dias, mulheres 90 (outros: 90, o prazo mais seguro).
function intervaloEmDias(genero: string): number {
  return genero === 'Masculino' ? 60 : 90;
}

const UM_DIA_EM_MS = 86_400_000;

@Injectable()
export class DoacoesService {
  private readonly logger = new Logger(DoacoesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventos: EventosService,
  ) {}

  // GET /doacoes?status=...&page=&limit= - a fila. Sem status, devolve só as em andamento.
  async listar({ status, page, limit }: ListarDoacoesQueryDto) {
    const where = status
      ? { doacao_status: StatusDoacao[status] }
      : { doacao_status: { in: STATUS_EM_ANDAMENTO } };
    // Fila: quem chegou primeiro aparece primeiro. Concluídas e canceladas: as mais recentes primeiro.
    const emAndamento = !status || status === 'AGUARDANDO_TRIAGEM' || status === 'AGUARDANDO_COLETA';

    const [total, doacoes] = await Promise.all([
      this.prisma.doacao.count({ where }),
      this.prisma.doacao.findMany({
        where,
        orderBy: { doacao_data_hora: emAndamento ? 'asc' : 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { doador: { select: DADOS_DO_DOADOR }, coleta: true },
      }),
    ]);

    return { data: doacoes.map((doacao) => this.formatar(doacao)), meta: this.meta(total, page, limit) };
  }

  // POST /doacoes - a Recepção coloca o doador na fila de atendimento.
  async abrir(dto: CreateDoacaoDto, solicitante: UsuarioAutenticado) {
    const doador = await this.prisma.doador.findFirst({
      where: { doador_id: dto.doador_id, doador_status: DOADOR_ATIVO },
    });
    if (!doador) throw new NotFoundException(`Doador ${dto.doador_id} não encontrado.`);

    // Duas doações ao mesmo tempo para a mesma pessoa não faz sentido (e é o clique duplo clássico).
    const aberta = await this.prisma.doacao.findFirst({
      where: { doador_id: doador.doador_id, doacao_status: { in: STATUS_EM_ANDAMENTO } },
    });
    if (aberta) {
      throw new ConflictException(
        `Este doador já tem uma doação em andamento (código ${aberta.doacao_codigo_bolsa}).`,
      );
    }

    // RN03: respeitar o intervalo desde a última doação concluída.
    const ultima = await this.prisma.doacao.findFirst({
      where: { doador_id: doador.doador_id, doacao_status: StatusDoacao.CONCLUIDA },
      orderBy: { doacao_data_hora: 'desc' },
    });
    if (ultima) {
      const intervalo = intervaloEmDias(doador.doador_genero);
      const diasPassados = Math.floor((Date.now() - ultima.doacao_data_hora.getTime()) / UM_DIA_EM_MS);
      if (diasPassados < intervalo) {
        const faltam = intervalo - diasPassados;
        throw new ConflictException(
          `Intervalo mínimo entre doações não cumprido: faltam ${faltam} dia(s) para este doador poder doar de novo.`,
        );
      }
    }

    const criada = await this.prisma.doacao.create({
      data: {
        doacao_codigo_bolsa: await this.gerarCodigoDaBolsa(),
        doacao_tipo: tipoParaBanco(dto.doacao_tipo),
        doacao_data_hora: new Date(),
        doacao_status_coleta: 0,
        doacao_resultado_exame: 'Pendente',
        doacao_status_devolutiva: 0,
        doador_id: doador.doador_id,
        doacao_status: StatusDoacao.AGUARDANDO_TRIAGEM,
        funcionario_id: solicitante.sub,
      },
      include: { doador: { select: DADOS_DO_DOADOR }, coleta: true },
    });
    return this.formatar(criada);
  }

  // PATCH /doacoes/:id/cancelar - o doador desistiu ou foi embora. Só vale antes da coleta.
  async cancelar(id: number) {
    await this.buscarOuFalhar(id);

    // updateMany com o status na condição: se duas pessoas clicarem juntas, só uma passa.
    const mudou = await this.prisma.doacao.updateMany({
      where: { doacao_id: id, doacao_status: { in: STATUS_EM_ANDAMENTO } },
      data: { doacao_status: StatusDoacao.CANCELADA },
    });
    if (mudou.count === 0) await this.falharPorStatus(id);

    return this.detalhar(id);
  }

  // DELETE /doacoes/:id - apaga uma doação aberta por engano, desde que ainda esteja aguardando triagem.
  async remover(id: number) {
    const doacao = await this.buscarOuFalhar(id);
    if (doacao.doacao_status !== StatusDoacao.AGUARDANDO_TRIAGEM) {
      throw new ConflictException(
        `Só é possível excluir uma doação que está aguardando triagem. Esta doação ${this.descricao(doacao.doacao_status)}.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const jaTemTriagem = await tx.triagem.count({ where: { doacao_id: id } });
      if (jaTemTriagem > 0) {
        throw new ConflictException('Esta doação já passou pela triagem e não pode ser excluída.');
      }
      await tx.doacao.delete({ where: { doacao_id: id } });
    });
  }

  // GET /triagem/perguntas - o questionário que o enfermeiro aplica.
  async listarPerguntas() {
    const perguntas = await this.prisma.triagem_pergunta.findMany({
      where: { triagem_pergunta_status: RESPOSTA_ATIVA },
      orderBy: { triagem_pergunta_id: 'asc' },
    });
    return perguntas.map((pergunta) => ({
      id: pergunta.triagem_pergunta_id,
      descricao: pergunta.triagem_pergunta_descricao,
    }));
  }

  // POST /doacoes/:id/triagem - salva sinais vitais + questionário de uma vez e decide o veredito.
  // Apto: a doação vai para AGUARDANDO_COLETA. Inapto: vai para CANCELADA.
  async registrarTriagem(id: number, dto: RegistrarTriagemDto, solicitante: UsuarioAutenticado) {
    const doacao = await this.buscarOuFalhar(id);
    if (doacao.doacao_status !== StatusDoacao.AGUARDANDO_TRIAGEM) {
      throw new ConflictException(`Não dá para registrar a triagem: esta doação ${this.descricao(doacao.doacao_status)}.`);
    }

    const perguntas = await this.prisma.triagem_pergunta.findMany({
      where: { triagem_pergunta_status: RESPOSTA_ATIVA },
    });
    const idsRespondidos = dto.respostas.map((resposta) => resposta.pergunta_id);

    if (new Set(idsRespondidos).size !== idsRespondidos.length) {
      throw new BadRequestException('Há perguntas respondidas mais de uma vez.');
    }
    const idsValidos = new Set(perguntas.map((pergunta) => pergunta.triagem_pergunta_id));
    const desconhecidas = idsRespondidos.filter((idPergunta) => !idsValidos.has(idPergunta));
    if (desconhecidas.length > 0) {
      throw new BadRequestException(`Perguntas inexistentes: ${desconhecidas.join(', ')}.`);
    }
    const faltando = perguntas.filter((pergunta) => !idsRespondidos.includes(pergunta.triagem_pergunta_id));
    if (faltando.length > 0) {
      throw new BadRequestException(
        `Responda todas as perguntas do questionário. Faltam: ${faltando.map((p) => p.triagem_pergunta_id).join(', ')}.`,
      );
    }

    const descricaoPorId = new Map(perguntas.map((p) => [p.triagem_pergunta_id, p.triagem_pergunta_descricao]));
    const resultado = avaliarTriagem({
      pesoKg: dto.peso_kg,
      pressaoArterial: dto.pressao_arterial,
      hemoglobina: dto.hemoglobina,
      genero: doacao.doador.doador_genero,
      respostasSim: dto.respostas
        .filter((resposta) => resposta.resposta)
        .map((resposta) => descricaoPorId.get(resposta.pergunta_id) ?? ''),
    });

    const triagemId = await this.prisma.$transaction(async (tx) => {
      const mudou = await tx.doacao.updateMany({
        where: { doacao_id: id, doacao_status: StatusDoacao.AGUARDANDO_TRIAGEM },
        data: { doacao_status: resultado.apto ? StatusDoacao.AGUARDANDO_COLETA : StatusDoacao.CANCELADA },
      });
      if (mudou.count === 0) throw new ConflictException('Esta doação já mudou de situação. Atualize a fila.');

      const triagem = await tx.triagem.create({
        data: {
          triagem_peso_kg: dto.peso_kg,
          triagem_pressao_arterial: dto.pressao_arterial,
          triagem_hemoglobina: dto.hemoglobina,
          triagem_data: new Date(),
          triagem_status: resultado.apto ? TRIAGEM_APTA : TRIAGEM_INAPTA,
          doacao_id: id,
          funcionario_id: solicitante.sub,
          triagem_resposta: {
            create: dto.respostas.map((resposta) => ({
              triagem_resposta_valor: resposta.resposta ? 1 : 0,
              pergunta_id: resposta.pergunta_id,
              triagem_resposta_status: RESPOSTA_ATIVA,
            })),
          },
        },
      });
      return triagem.triagem_id;
    });

    // Triagem inapta: o doador recebe um aviso no portal (se apto, ele segue para a coleta e não há aviso).
    if (!resultado.apto) {
      await this.avisarDoador(doacao.doador.doador_id, avisoTriagemInapta(resultado.motivos));
    }

    return {
      doacao: await this.detalhar(id),
      triagem: { triagem_id: triagemId, apto: resultado.apto, motivos: resultado.motivos },
    };
  }

  // POST /doacoes/:id/coleta - registra o volume da bolsa e conclui a doação.
  async registrarColeta(id: number, dto: RegistrarColetaDto, solicitante: UsuarioAutenticado) {
    const doacao = await this.buscarOuFalhar(id);
    if (doacao.doacao_status !== StatusDoacao.AGUARDANDO_COLETA) {
      throw new ConflictException(`Não dá para registrar a coleta: esta doação ${this.descricao(doacao.doacao_status)}.`);
    }

    const coleta = await this.prisma.$transaction(async (tx) => {
      const mudou = await tx.doacao.updateMany({
        where: { doacao_id: id, doacao_status: StatusDoacao.AGUARDANDO_COLETA },
        data: { doacao_status: StatusDoacao.CONCLUIDA, doacao_status_coleta: COLETA_FEITA },
      });
      if (mudou.count === 0) throw new ConflictException('Esta doação já mudou de situação. Atualize a fila.');

      return tx.coleta.create({
        data: {
          coleta_volume_ml: dto.volume_ml,
          coleta_data_hora: new Date(),
          coleta_status: COLETA_FEITA,
          doacao_id: id,
          funcionario_id: solicitante.sub,
        },
      });
    });

    // Depois de gravar: avisa o Estoque. Se o aviso falhar, a coleta já está salva e não desfazemos.
    try {
      this.eventos.publicarBolsaColetada({
        doacao_id: id,
        codigo_bolsa: doacao.doacao_codigo_bolsa,
        tipo_sanguineo: doacao.doador.doador_tipo_sanguineo,
        fator_rh: doacao.doador.doador_fator_rh,
        volume_ml: coleta.coleta_volume_ml,
      });
    } catch {
      // O próprio EventosService registra o problema no log.
    }

    await this.avisarDoador(doacao.doador.doador_id, avisoColetaConcluida(coleta.coleta_volume_ml));

    return { doacao: await this.detalhar(id), coleta: { coleta_id: coleta.coleta_id, volume_ml: coleta.coleta_volume_ml } };
  }

  // GET /doadores/:id/doacoes - a equipe vê o histórico de qualquer um; o doador, só o próprio.
  async historicoDoDoador(doadorId: number, solicitante: UsuarioAutenticado, paginacao: PaginacaoQueryDto) {
    const doador = await this.prisma.doador.findFirst({ where: { doador_id: doadorId, doador_status: DOADOR_ATIVO } });
    if (!doador) throw new NotFoundException(`Doador ${doadorId} não encontrado.`);

    const equipe: Perfil[] = PERFIS_CONSULTA;
    if (!equipe.includes(solicitante.role) && doador.usuario_id !== solicitante.sub) {
      throw new ForbiddenException('Você só pode acessar os seus próprios dados');
    }
    return this.historico(doador.doador_id, paginacao);
  }

  // GET /doadores/me/doacoes - o doador logado vê o próprio histórico.
  async meuHistorico(usuarioId: number, paginacao: PaginacaoQueryDto) {
    const doador = await this.prisma.doador.findFirst({ where: { usuario_id: usuarioId, doador_status: DOADOR_ATIVO } });
    if (!doador) throw new NotFoundException('Você ainda não tem cadastro de doador.');
    return this.historico(doador.doador_id, paginacao);
  }

  // Histórico = doações que realmente aconteceram (concluídas), da mais recente para a mais antiga.
  private async historico(doadorId: number, { page, limit }: PaginacaoQueryDto) {
    const where = { doador_id: doadorId, doacao_status: StatusDoacao.CONCLUIDA };
    const [total, doacoes] = await Promise.all([
      this.prisma.doacao.count({ where }),
      this.prisma.doacao.findMany({
        where,
        orderBy: { doacao_data_hora: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { coleta: true },
      }),
    ]);

    return {
      data: doacoes.map((doacao) => ({
        doacao_id: doacao.doacao_id,
        doacao_codigo_bolsa: doacao.doacao_codigo_bolsa,
        doacao_tipo: tipoParaApi(doacao.doacao_tipo),
        doacao_data_hora: doacao.doacao_data_hora,
        doacao_resultado_exame: doacao.doacao_resultado_exame,
        doacao_status_devolutiva: doacao.doacao_status_devolutiva,
        volume_ml: doacao.coleta[0]?.coleta_volume_ml ?? null,
      })),
      meta: this.meta(total, page, limit),
    };
  }

  // ---------- apoio ----------

  // Cria o aviso do portal. Roda DEPOIS de gravar a triagem ou a coleta: se o aviso falhar,
  // o atendimento já está salvo e não desfazemos nada, só registramos no log.
  private async avisarDoador(doadorId: number, aviso: TextoDeAviso): Promise<void> {
    try {
      await this.prisma.notificacao.create({
        data: {
          notificacao_titulo: aviso.titulo,
          notificacao_mensagem: aviso.mensagem,
          notificacao_data_envio: new Date(),
          notificacao_lida: 0,
          doador_id: doadorId,
        },
      });
    } catch (erro) {
      this.logger.error(`Não foi possível criar o aviso do doador ${doadorId}: ${String(erro)}`);
    }
  }

  private meta(total: number, page: number, limit: number) {
    return { total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  private descricao(status: number): string {
    return DESCRICAO_DO_STATUS[status] ?? 'está em uma situação desconhecida';
  }

  // Busca a doação (com o doador) ou lança 404. Uso interno: não checa permissão.
  private async buscarOuFalhar(id: number) {
    const doacao = await this.prisma.doacao.findUnique({
      where: { doacao_id: id },
      include: { doador: { select: DADOS_DO_DOADOR } },
    });
    if (!doacao) throw new NotFoundException(`Doação ${id} não encontrada.`);
    return doacao;
  }

  private async detalhar(id: number) {
    const doacao = await this.prisma.doacao.findUnique({
      where: { doacao_id: id },
      include: { doador: { select: DADOS_DO_DOADOR }, coleta: true },
    });
    if (!doacao) throw new NotFoundException(`Doação ${id} não encontrada.`);
    return this.formatar(doacao);
  }

  // Chamado quando o updateMany não encontrou a doação no status esperado: explica o motivo.
  private async falharPorStatus(id: number): Promise<never> {
    const atual = await this.buscarOuFalhar(id);
    throw new ConflictException(`Esta doação ${this.descricao(atual.doacao_status)}.`);
  }

  // Código curto e legível para a etiqueta da bolsa. Ex.: HV261128K3F9Q (cabe nos 20 caracteres do banco).
  private async gerarCodigoDaBolsa(): Promise<string> {
    const hoje = new Date().toISOString().slice(2, 10).replace(/-/g, '');
    for (let tentativa = 0; tentativa < 5; tentativa++) {
      const sufixo = randomBytes(4).toString('hex').slice(0, 5).toUpperCase();
      const codigo = `HV${hoje}${sufixo}`;
      const existe = await this.prisma.doacao.findFirst({ where: { doacao_codigo_bolsa: codigo } });
      if (!existe) return codigo;
    }
    throw new ConflictException('Não foi possível gerar o código da bolsa. Tente de novo.');
  }

  // Formato que a API devolve. O status vira texto; o tipo, "Sangue Total"/"Aférese"/"Autóloga".
  private formatar(doacao: {
    doacao_id: number;
    doacao_codigo_bolsa: string;
    doacao_tipo: Parameters<typeof tipoParaApi>[0];
    doacao_data_hora: Date;
    doacao_status: number;
    doacao_resultado_exame: string;
    doacao_status_devolutiva: number;
    doador: {
      doador_id: number;
      doador_nome: string;
      doador_cpf: string;
      doador_data_nascimento: Date;
      doador_genero: string;
      doador_tipo_sanguineo: string | null;
      doador_fator_rh: string | null;
    };
    coleta?: { coleta_volume_ml: number; coleta_data_hora: Date }[];
  }) {
    const coleta = doacao.coleta?.[0];
    return {
      doacao_id: doacao.doacao_id,
      doacao_codigo_bolsa: doacao.doacao_codigo_bolsa,
      doacao_tipo: tipoParaApi(doacao.doacao_tipo),
      doacao_data_hora: doacao.doacao_data_hora,
      doacao_status: nomeDoStatus(doacao.doacao_status),
      doacao_resultado_exame: doacao.doacao_resultado_exame,
      doacao_status_devolutiva: doacao.doacao_status_devolutiva,
      doador: {
        doador_id: doacao.doador.doador_id,
        doador_nome: doacao.doador.doador_nome,
        doador_cpf: doacao.doador.doador_cpf,
        // AAAA-MM-DD, o mesmo formato que o front usa.
        doador_data_nascimento: doacao.doador.doador_data_nascimento.toISOString().slice(0, 10),
        doador_genero: doacao.doador.doador_genero,
        doador_tipo_sanguineo: doacao.doador.doador_tipo_sanguineo,
        doador_fator_rh: doacao.doador.doador_fator_rh,
      },
      coleta: coleta ? { volume_ml: coleta.coleta_volume_ml, data_hora: coleta.coleta_data_hora } : null,
    };
  }
}