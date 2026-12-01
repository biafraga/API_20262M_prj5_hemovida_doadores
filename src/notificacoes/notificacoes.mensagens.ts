// Textos dos avisos que o back cria sozinho. Ficam aqui para ser fácil mudar a redação.
// Limites do banco: título 100 caracteres, mensagem 255.

export interface TextoDeAviso {
  titulo: string;
  mensagem: string;
}

function cortar(texto: string, limite: number): string {
  return texto.length <= limite ? texto : `${texto.slice(0, limite - 3)}...`;
}

export function avisoColetaConcluida(volumeMl: number): TextoDeAviso {
  return {
    titulo: 'Obrigado por doar!',
    mensagem: cortar(
      `Sua doação foi registrada com sucesso (${volumeMl} ml). Obrigado por ajudar a salvar vidas! O resultado dos exames aparece aqui quando estiver pronto.`,
      255,
    ),
  };
}

export function avisoTriagemInapta(motivos: string[]): TextoDeAviso {
  return {
    titulo: 'Hoje não foi possível doar',
    mensagem: cortar(
      `A triagem não liberou a doação de hoje. ${motivos.join(' ')} Fale com a equipe do hemocentro para saber quando voltar.`,
      255,
    ),
  };
}