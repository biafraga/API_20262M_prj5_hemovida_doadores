import { Controller, Get, Param, ParseIntPipe, Patch, Query } from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { UsuarioAtual } from '../auth/decorators/usuario-atual.decorator';
import { Perfil, UsuarioAutenticado } from '../auth/tipos/usuario-autenticado';
import { PaginacaoQueryDto } from '../common/dto/paginacao-query.dto';
import { NotificacoesService } from './notificacoes.service';

// Os avisos do portal do doador. Só o próprio doador lê e marca, e o id dele vem do token (rota /me).
@Controller('doadores/me/notificacoes')
export class NotificacoesController {
  constructor(private readonly notificacoesService: NotificacoesService) {}

  @Roles(Perfil.DOADOR)
  @Get()
  listar(@UsuarioAtual() solicitante: UsuarioAutenticado, @Query() paginacao: PaginacaoQueryDto) {
    return this.notificacoesService.listar(solicitante.sub, paginacao);
  }

  @Roles(Perfil.DOADOR)
  @Patch(':id/lida')
  marcarComoLida(@UsuarioAtual() solicitante: UsuarioAutenticado, @Param('id', ParseIntPipe) id: number) {
    return this.notificacoesService.marcarComoLida(solicitante.sub, id);
  }
}