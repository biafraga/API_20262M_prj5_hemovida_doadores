import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsNumber, Matches, Max, Min, ValidateNested, } from 'class-validator';

export class RespostaTriagemDto {
  @IsInt()
  @Min(1)
  pergunta_id!: number;

  // true = "Sim", false = "Não"
  @IsBoolean()
  resposta!: boolean;
}

// O veredito (apto ou não) NÃO vem no corpo: o back calcula a partir dos números e das respostas.
export class RegistrarTriagemDto {
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(400)
  peso_kg!: number;

  @Matches(/^\d{2,3}\/\d{2,3}$/, { message: 'pressao_arterial deve estar no formato 120/80' })
  pressao_arterial!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(30)
  hemoglobina!: number;

  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RespostaTriagemDto)
  respostas!: RespostaTriagemDto[];
}