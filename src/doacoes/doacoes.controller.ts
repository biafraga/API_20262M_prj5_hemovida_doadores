import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, Patch, Post, Query, } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { UsuarioAtual } from '../auth/decorators/usuario-atual.decorator';
import { Perfil, UsuarioAutenticado } from '../auth/tipos/usuario-autenticado';
import { PaginacaoQueryDto } from '../common/dto/paginacao-query.dto';
import { PERFIS_CONSULTA, PERFIS_GESTAO } from '../doadores/doadores.perfis';
import { DoacoesService } from './doacoes.service';
import { ResumoService } from './resumo.service';
import { PERFIS_CLINICA } from './doacoes.perfis';
import { CreateDoacaoDto } from './dto/create-doacao.dto';
import { ListarDoacoesQueryDto } from './dto/listar-doacoes-query.dto';
import { RegistrarColetaDto } from './dto/registrar-coleta.dto';
import { RegistrarTriagemDto } from './dto/registrar-triagem.dto';

// Todas as rotas exigem token (guard global). O @Roles restringe por perfil.
@Controller('doacoes')
export class DoacoesController {
  constructor(
    private readonly doacoesService: DoacoesService,
    private readonly resumoService: ResumoService,
  ) {}

  // Números do início do painel (doações de hoje, coletas de hoje, doações da semana por tipo).
  @Roles(...PERFIS_CONSULTA)
  @Get('resumo')
  resumo() {
    return this.resumoService.resumo();
  }

  // A fila. ?status=AGUARDANDO_TRIAGEM | AGUARDANDO_COLETA | CONCLUIDA | CANCELADA (sem status: em andamento)
  @Roles(...PERFIS_CONSULTA)
  @Get()
  listar(@Query() consulta: ListarDoacoesQueryDto) {
    return this.doacoesService.listar(consulta);
  }

  // "Abrir nova doação" da Recepção.
  @Roles(...PERFIS_GESTAO)
  @Post()
  abrir(@Body() dto: CreateDoacaoDto, @UsuarioAtual() solicitante: UsuarioAutenticado) {
    return this.doacoesService.abrir(dto, solicitante);
  }

  // O botão X / "Cancelar coleta": tira da fila (antes da coleta). Recepção, Admin e Enfermagem,
  // porque o botão também aparece na tela de triagem/coleta.
  @Roles(...PERFIS_GESTAO, Perfil.ENFERMAGEM)
  @Patch(':id/cancelar')
  cancelar(@Param('id', ParseIntPipe) id: number) {
    return this.doacoesService.cancelar(id);
  }

  // Doação aberta por engano (só antes da triagem).
  @Roles(...PERFIS_GESTAO)
  @HttpCode(204)
  @Delete(':id')
  remover(@Param('id', ParseIntPipe) id: number) {
    return this.doacoesService.remover(id);
  }

  @Roles(...PERFIS_CLINICA)
  @Post(':id/triagem')
  registrarTriagem(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RegistrarTriagemDto,
    @UsuarioAtual() solicitante: UsuarioAutenticado,
  ) {
    return this.doacoesService.registrarTriagem(id, dto, solicitante);
  }

  @Roles(...PERFIS_CLINICA)
  @Post(':id/coleta')
  registrarColeta(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RegistrarColetaDto,
    @UsuarioAtual() solicitante: UsuarioAutenticado,
  ) {
    return this.doacoesService.registrarColeta(id, dto, solicitante);
  }
}

// Perguntas do questionário de triagem.
@Controller('triagem')
export class TriagemController {
  constructor(private readonly doacoesService: DoacoesService) {}

  @Roles(...PERFIS_CLINICA)
  @Get('perguntas')
  listarPerguntas() {
    return this.doacoesService.listarPerguntas();
  }
}

// Histórico de doações de um doador. Fica no prefixo /doadores para o gateway já encaminhar.
@Controller('doadores')
export class HistoricoDoadorController {
  constructor(private readonly doacoesService: DoacoesService) {}

  // "me" vem ANTES de ":id", senão o Nest tentaria ler "me" como número.
  @Roles(Perfil.DOADOR)
  @Get('me/doacoes')
  meuHistorico(@UsuarioAtual() solicitante: UsuarioAutenticado, @Query() paginacao: PaginacaoQueryDto) {
    return this.doacoesService.meuHistorico(solicitante.sub, paginacao);
  }

  @Roles(Perfil.DOADOR, ...PERFIS_CONSULTA)
  @Get(':id/doacoes')
  historico(
    @Param('id', ParseIntPipe) id: number,
    @UsuarioAtual() solicitante: UsuarioAutenticado,
    @Query() paginacao: PaginacaoQueryDto,
  ) {
    return this.doacoesService.historicoDoDoador(id, solicitante, paginacao);
  }
}