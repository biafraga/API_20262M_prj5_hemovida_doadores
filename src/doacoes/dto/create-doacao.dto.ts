import { IsIn, IsInt, Min } from 'class-validator';
import { TIPOS_DE_DOACAO } from '../doacoes.status';
import type { TipoDeDoacao } from '../doacoes.status';

export class CreateDoacaoDto {
  @IsInt()
  @Min(1)
  doador_id!: number;

  @IsIn(TIPOS_DE_DOACAO)
  doacao_tipo!: TipoDeDoacao;
}