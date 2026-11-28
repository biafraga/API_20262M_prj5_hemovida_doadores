import { IsIn, IsOptional } from 'class-validator';
import { PaginacaoQueryDto } from '../../common/dto/paginacao-query.dto';
import { NOMES_STATUS } from '../doacoes.status';
import type { NomeStatusDoacao } from '../doacoes.status';

// GET /doacoes?status=AGUARDANDO_TRIAGEM&page=1&limit=10
// Sem status: só as doações em andamento (aguardando triagem ou coleta).
export class ListarDoacoesQueryDto extends PaginacaoQueryDto {
  @IsOptional()
  @IsIn(NOMES_STATUS)
  status?: NomeStatusDoacao;
}