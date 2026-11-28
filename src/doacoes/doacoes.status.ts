import type { doacao_doacao_tipo } from '../generated/prisma/enums';

// doacao_status é um INT no banco. A API fala em nomes (texto); os números ficam só no banco.
export const StatusDoacao = {
  CANCELADA: 0,
  AGUARDANDO_TRIAGEM: 1,
  AGUARDANDO_COLETA: 2,
  CONCLUIDA: 3,
} as const;

export type NomeStatusDoacao = keyof typeof StatusDoacao;

export const NOMES_STATUS = Object.keys(StatusDoacao) as NomeStatusDoacao[];

// Doações "em andamento": o doador está no hemocentro e ainda não terminou.
export const STATUS_EM_ANDAMENTO: number[] = [StatusDoacao.AGUARDANDO_TRIAGEM, StatusDoacao.AGUARDANDO_COLETA];

export function nomeDoStatus(numero: number): NomeStatusDoacao | 'DESCONHECIDO' {
  const achou = NOMES_STATUS.find((nome) => StatusDoacao[nome] === numero);
  return achou ?? 'DESCONHECIDO';
}

// Usado nas mensagens de erro 409: "Esta doação já foi cancelada."
export const DESCRICAO_DO_STATUS: Record<number, string> = {
  [StatusDoacao.CANCELADA]: 'já foi cancelada',
  [StatusDoacao.AGUARDANDO_TRIAGEM]: 'está aguardando triagem',
  [StatusDoacao.AGUARDANDO_COLETA]: 'está aguardando coleta',
  [StatusDoacao.CONCLUIDA]: 'já foi concluída',
};

// A API usa os mesmos textos do front ("Sangue Total", "Aférese", "Autóloga").
// No Prisma o enum não aceita espaço nem acento, então convertemos nos dois sentidos.
export const TIPOS_DE_DOACAO = ['Sangue Total', 'Aférese', 'Autóloga'] as const;
export type TipoDeDoacao = (typeof TIPOS_DE_DOACAO)[number];

const TIPO_PARA_BANCO: Record<TipoDeDoacao, doacao_doacao_tipo> = {
  'Sangue Total': 'Sangue_Total',
  Aférese: 'Aferese',
  Autóloga: 'Autologa',
};

export function tipoParaBanco(tipo: TipoDeDoacao): doacao_doacao_tipo {
  return TIPO_PARA_BANCO[tipo];
}

export function tipoParaApi(tipo: doacao_doacao_tipo): TipoDeDoacao {
  const achou = (Object.keys(TIPO_PARA_BANCO) as TipoDeDoacao[]).find((chave) => TIPO_PARA_BANCO[chave] === tipo);
  return achou ?? 'Sangue Total';
}