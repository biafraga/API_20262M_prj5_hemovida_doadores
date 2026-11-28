// Regras clínicas da triagem. São as mesmas do front (src/lib/triagem.ts), mas quem decide
// de verdade é o back: o front só mostra o resultado, nunca manda o veredito.

export const PESO_MINIMO_KG = 50; // RN02
export const SISTOLICA = { min: 90, max: 180 };
export const DIASTOLICA = { min: 60, max: 100 };

// Mulheres 12,5 e homens 13,0. Para "Outros" usamos o menor valor (mesma escolha do front).
export function hemoglobinaMinima(genero: string): number {
  return genero === 'Masculino' ? 13 : 12.5;
}

// "120/80" vira { sistolica: 120, diastolica: 80 }. Formato errado vira null.
export function lerPressao(texto: string): { sistolica: number; diastolica: number } | null {
  const achou = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})\s*$/.exec(texto);
  if (!achou) return null;
  return { sistolica: Number(achou[1]), diastolica: Number(achou[2]) };
}

const dentro = (valor: number, faixa: { min: number; max: number }) => valor >= faixa.min && valor <= faixa.max;

export interface EntradaDaTriagem {
  pesoKg: number;
  pressaoArterial: string;
  hemoglobina: number;
  genero: string;
  // Descrição das perguntas que o doador respondeu "Sim".
  respostasSim: string[];
}

export interface ResultadoDaTriagem {
  apto: boolean;
  // Por que não foi apto. Vazio quando apto.
  motivos: string[];
}

// Só é apto se os 3 sinais estiverem na faixa E nenhuma resposta for "Sim".
export function avaliarTriagem(entrada: EntradaDaTriagem): ResultadoDaTriagem {
  const motivos: string[] = [];

  if (entrada.pesoKg < PESO_MINIMO_KG) {
    motivos.push(`Peso abaixo do mínimo de ${PESO_MINIMO_KG} kg.`);
  }

  const pressao = lerPressao(entrada.pressaoArterial);
  if (!pressao) {
    motivos.push('Pressão arterial em formato inválido.');
  } else {
    if (!dentro(pressao.sistolica, SISTOLICA)) {
      motivos.push(`Pressão sistólica fora da faixa (${SISTOLICA.min} a ${SISTOLICA.max} mmHg).`);
    }
    if (!dentro(pressao.diastolica, DIASTOLICA)) {
      motivos.push(`Pressão diastólica fora da faixa (${DIASTOLICA.min} a ${DIASTOLICA.max} mmHg).`);
    }
  }

  const minimo = hemoglobinaMinima(entrada.genero);
  if (entrada.hemoglobina < minimo) {
    motivos.push(`Hemoglobina abaixo do mínimo de ${String(minimo).replace('.', ',')} g/dL.`);
  }

  for (const descricao of entrada.respostasSim) {
    motivos.push(`Resposta "Sim" no questionário: ${descricao}`);
  }

  return { apto: motivos.length === 0, motivos };
}