import { IsInt, IsOptional, Max, Min } from 'class-validator';

// RN04: o volume padrão é 450 ml. Só precisa mandar se for diferente.
export class RegistrarColetaDto {
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(1000)
  volume_ml: number = 450;
}