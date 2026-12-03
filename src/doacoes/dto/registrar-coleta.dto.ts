import { IsInt, IsOptional, Max, Min } from 'class-validator';

// RN04: o volume padrão é 450 ml. Só precisa mandar se for diferente.
// Portaria GM/MS 158/2016 (art. 51): o volume padrão é 450 ml, com variação de 10% (405 a 495 ml).
export class RegistrarColetaDto {
  @IsOptional()
  @IsInt()
  @Min(405)
  @Max(495)
  volume_ml: number = 450;
}