-- Perguntas do questionário de triagem.
-- Só insere se a tabela estiver VAZIA, então pode rodar mais de uma vez sem duplicar.
-- Rode no banco hemovida depois de conferir: SELECT * FROM triagem_pergunta;
INSERT INTO triagem_pergunta (triagem_pergunta_descricao, triagem_pergunta_tipo, triagem_pergunta_status)
SELECT descricao, 'SIM_NAO', 1 FROM (
  SELECT 'Teve febre, gripe, resfriado ou infecção nos últimos 7 dias?' AS descricao
  UNION ALL SELECT 'Fez uso de antibióticos ou anti-inflamatórios nos últimos 15 dias?'
  UNION ALL SELECT 'Fez tatuagem, maquiagem definitiva, colocou piercing ou realizou endoscopia nos últimos 12 meses?'
  UNION ALL SELECT 'Passou por procedimento dentário recente ou cirurgia nos últimos 6 meses?'
  UNION ALL SELECT 'Já teve diagnóstico de hepatite (após os 11 anos), HIV, doença de Chagas, sífilis ou diabetes insulino-dependente?'
  UNION ALL SELECT 'Está grávida, em período pós-parto (menos de 3 a 6 meses) ou amamentando bebê menor de 12 meses?'
) AS perguntas
WHERE NOT EXISTS (SELECT 1 FROM triagem_pergunta);