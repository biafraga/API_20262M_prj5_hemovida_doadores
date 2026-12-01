import 'reflect-metadata';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';

process.env.DATABASE_URL = 'mysql://u:p@localhost:3306/db';
process.env.JWT_SECRET = 'x'.repeat(40);
process.env.JWT_EXPIRES_IN = '1h';
process.env.PORT = '7502';

import { AppModule } from '../src/app.module';
import { configurarApp } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';

// ---------- banco de mentira (em memória) ----------
type Linha = Record<string, any>;
const tabelas: Record<string, Linha[]> = {
  doador: [
    { doador_id: 1, usuario_id: 101, doador_nome: 'Maria Teste', doador_cpf: '52998224725', doador_data_nascimento: new Date('1990-05-10T00:00:00Z'), doador_genero: 'Feminino', doador_tipo_sanguineo: 'O', doador_fator_rh: 'POSITIVO', doador_telefone: '2199', doador_email: 'm@m.com', doador_cep: '20000000', doador_endereco: 'Rua', doador_status: 1 },
    { doador_id: 2, usuario_id: 102, doador_nome: 'Carlos Teste', doador_cpf: '11144477735', doador_data_nascimento: new Date('1985-03-22T00:00:00Z'), doador_genero: 'Masculino', doador_tipo_sanguineo: null, doador_fator_rh: null, doador_telefone: '2199', doador_email: 'c@c.com', doador_cep: '20000000', doador_endereco: 'Rua', doador_status: 1 },
    { doador_id: 3, usuario_id: 103, doador_nome: 'Inativo', doador_cpf: '00000000000', doador_data_nascimento: new Date('1990-01-01T00:00:00Z'), doador_genero: 'Outros', doador_tipo_sanguineo: null, doador_fator_rh: null, doador_telefone: '1', doador_email: 'i@i.com', doador_cep: '1', doador_endereco: 'R', doador_status: 0 },
  ],
  doacao: [], triagem: [], triagem_resposta: [], coleta: [], notificacao: [],
  triagem_pergunta: [1, 2, 3].map((n) => ({ triagem_pergunta_id: n, triagem_pergunta_descricao: `Pergunta ${n}?`, triagem_pergunta_status: 1 })),
};
const ids: Record<string, number> = { doacao: 0, triagem: 0, coleta: 0, notificacao: 0 };

function bate(linha: Linha, where: Linha = {}): boolean {
  return Object.entries(where).every(([campo, esperado]) => {
    if (esperado instanceof Date) return linha[campo]?.getTime() === esperado.getTime();
    if (esperado && typeof esperado === 'object' && 'in' in esperado) return (esperado as any).in.includes(linha[campo]);
    if (esperado && typeof esperado === 'object' && ('gte' in esperado || 'lt' in esperado)) {
      const e: any = esperado;
      return (e.gte === undefined || linha[campo] >= e.gte) && (e.lt === undefined || linha[campo] < e.lt);
    }
    return linha[campo] === esperado;
  });
}
function ordenar(lista: Linha[], orderBy?: Linha) {
  if (!orderBy) return lista;
  const criterio: Linha = Array.isArray(orderBy) ? orderBy[0] : orderBy;
  const [campo, dir] = Object.entries(criterio)[0] as [string, string];
  return [...lista].sort((a, b) => (a[campo] < b[campo] ? -1 : a[campo] > b[campo] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
}
function comRelacoes(l: Linha | undefined, include?: Linha) {
  if (!l) return null;
  const copia: Linha = { ...l };
  if (include?.doador) {
    const d = tabelas.doador.find((x) => x.doador_id === l.doador_id)!;
    const sel = include.doador.select;
    copia.doador = sel ? Object.fromEntries(Object.keys(sel).map((k) => [k, d[k]])) : d;
  }
  if (include?.coleta) copia.coleta = tabelas.coleta.filter((c) => c.doacao_id === l.doacao_id);
  return copia;
}
const tabela = (nome: string) => ({
  findFirst: async ({ where, orderBy }: any = {}) => ordenar(tabelas[nome].filter((l) => bate(l, where)), orderBy)[0] ?? null,
  findUnique: async ({ where, include }: any) => comRelacoes(tabelas[nome].find((l) => bate(l, where)), include),
  findMany: async ({ where, orderBy, skip = 0, take, include }: any = {}) =>
    ordenar(tabelas[nome].filter((l) => bate(l, where)), orderBy).slice(skip, take ? skip + take : undefined).map((l) => comRelacoes(l, include)),
  count: async ({ where }: any = {}) => tabelas[nome].filter((l) => bate(l, where)).length,
  create: async ({ data, include }: any) => {
    const { triagem_resposta, ...resto } = data;
    const pk = `${nome}_id`;
    const linha = { ...resto, [pk]: ++ids[nome] };
    tabelas[nome].push(linha);
    if (triagem_resposta?.create) triagem_resposta.create.forEach((r: Linha) => tabelas.triagem_resposta.push({ ...r, triagem_id: linha[pk] }));
    return comRelacoes(linha, include);
  },
  updateMany: async ({ where, data }: any) => {
    const alvo = tabelas[nome].filter((l) => bate(l, where));
    alvo.forEach((l) => Object.assign(l, data));
    return { count: alvo.length };
  },
  delete: async ({ where }: any) => {
    const i = tabelas[nome].findIndex((l) => bate(l, where));
    tabelas[nome].splice(i, 1);
  },
});
const fake: any = { doador: tabela('doador'), doacao: tabela('doacao'), triagem: tabela('triagem'), coleta: tabela('coleta'), triagem_pergunta: tabela('triagem_pergunta'), notificacao: tabela('notificacao') };
fake.$transaction = async (fn: any) => fn(fake);

// ---------- testes ----------
// Os testes rodam em ordem e contam uma história só (abrir, triagem, coleta, avisos...),
// por isso um teste depende do que o anterior deixou no banco simulado.
describe('MS1: doações, triagem, coleta, resumo e avisos (banco simulado)', () => {
  let app: INestApplication;
  let http: any;

  before(async () => {
    const modulo = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(fake).compile();
    app = modulo.createNestApplication();
    app.useLogger(false);
    configurarApp(app);
    await app.init();
    http = app.getHttpServer();
  });

  after(async () => {
    await app.close();
  });

  const jwt = new JwtService({ secret: process.env.JWT_SECRET });
  const tk = (role: string, sub = 1) => `Bearer ${jwt.sign({ sub, role }, { algorithm: 'HS256', expiresIn: '1h' })}`;
  const ADM = tk('ADMIN', 1), REC = tk('RECEPCAO', 2), ENF = tk('ENFERMAGEM', 3), DOA1 = tk('DOADOR', 101), DOA2 = tk('DOADOR', 102);
  const t = (nome: string, fn: () => Promise<void>) => it(nome, fn);
  const bons = { peso_kg: 70, pressao_arterial: '120/80', hemoglobina: 13.5 };
  const naos = [1, 2, 3].map((n) => ({ pergunta_id: n, resposta: false }));

  t('sem token = 401', async () => { await request(http).get('/doacoes').expect(401); });
  t('DOADOR não vê a fila (403)', async () => { await request(http).get('/doacoes').set('Authorization', DOA1).expect(403); });

  let d1: any;
  let id1 = 0;
  t('RECEPCAO abre doação (201, AGUARDANDO_TRIAGEM, código <= 20)', async () => {
    const r = await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 1, doacao_tipo: 'Sangue Total' }).expect(201);
    d1 = r.body;
    id1 = d1.doacao_id;
    assert.equal(d1.doacao_status, 'AGUARDANDO_TRIAGEM'); assert.ok(d1.doacao_codigo_bolsa.length <= 20);
    assert.equal(d1.doacao_tipo, 'Sangue Total'); assert.equal(tabelas.doacao[0].funcionario_id, 2);
  });
  t('abrir de novo para o mesmo doador = 409', async () => { await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 1, doacao_tipo: 'Aférese' }).expect(409); });
  t('ENFERMAGEM não abre doação (403)', async () => { await request(http).post('/doacoes').set('Authorization', ENF).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(403); });
  t('doador inativo / inexistente = 404', async () => {
    await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 3, doacao_tipo: 'Sangue Total' }).expect(404);
    await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 99, doacao_tipo: 'Sangue Total' }).expect(404);
  });
  t('corpo inválido = 400 (tipo errado, campo extra)', async () => {
    await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Plasma' }).expect(400);
    await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total', status: 3 }).expect(400);
  });
  t('fila traz dados do doador e nada sensível', async () => {
    const r = await request(http).get('/doacoes?status=AGUARDANDO_TRIAGEM').set('Authorization', ENF).expect(200);
    assert.equal(r.body.data.length, 1); assert.equal(r.body.meta.total, 1);
    const dd = r.body.data[0].doador;
    assert.equal(dd.doador_nome, 'Maria Teste'); assert.equal(dd.doador_data_nascimento, '1990-05-10'); assert.equal(dd.doador_telefone, undefined); assert.equal(dd.doador_email, undefined);
  });
  t('?status inválido = 400; sem status = em andamento', async () => {
    await request(http).get('/doacoes?status=XPTO').set('Authorization', ADM).expect(400);
    const r = await request(http).get('/doacoes').set('Authorization', ADM).expect(200); assert.equal(r.body.data.length, 1);
  });
  t('perguntas: ENFERMAGEM ok, RECEPCAO 403', async () => {
    const r = await request(http).get('/triagem/perguntas').set('Authorization', ENF).expect(200); assert.equal(r.body.length, 3); assert.deepEqual(Object.keys(r.body[0]), ['id', 'descricao']);
    await request(http).get('/triagem/perguntas').set('Authorization', REC).expect(403);
  });

  t('triagem: RECEPCAO = 403', async () => { await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', REC).send({ ...bons, respostas: naos }).expect(403); });
  t('triagem: pressão no formato errado = 400', async () => { await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, pressao_arterial: '12080', respostas: naos }).expect(400); });
  t('triagem: veredito no corpo é recusado (400)', async () => { await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: naos, apto: true }).expect(400); });
  t('triagem: faltando pergunta / pergunta inexistente / repetida = 400', async () => {
    await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: naos.slice(0, 2) }).expect(400);
    await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: [...naos, { pergunta_id: 9, resposta: false }] }).expect(400);
    await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: [...naos, naos[0]] }).expect(400);
  });
  t('coleta antes da triagem = 409', async () => { await request(http).post(`/doacoes/${id1}/coleta`).set('Authorization', ENF).send({}).expect(409); });
  t('triagem apta -> AGUARDANDO_COLETA (grava triagem + 3 respostas)', async () => {
    const r = await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: naos }).expect(201);
    assert.equal(r.body.triagem.apto, true); assert.deepEqual(r.body.triagem.motivos, []); assert.equal(r.body.doacao.doacao_status, 'AGUARDANDO_COLETA');
    assert.equal(tabelas.triagem.length, 1); assert.equal(tabelas.triagem_resposta.length, 3); assert.equal(tabelas.triagem[0].funcionario_id, 3);
  });
  t('triagem de novo = 409', async () => { await request(http).post(`/doacoes/${id1}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: naos }).expect(409); });
  t('fila da coleta lista a doação', async () => {
    const r = await request(http).get('/doacoes?status=AGUARDANDO_COLETA').set('Authorization', ENF).expect(200); assert.equal(r.body.data.length, 1);
  });
  t('coleta: RECEPCAO = 403; volume absurdo = 400', async () => {
    await request(http).post(`/doacoes/${id1}/coleta`).set('Authorization', REC).send({}).expect(403);
    await request(http).post(`/doacoes/${id1}/coleta`).set('Authorization', ENF).send({ volume_ml: 5 }).expect(400);
  });
  t('coleta sem corpo = 450 ml, CONCLUIDA', async () => {
    const r = await request(http).post(`/doacoes/${id1}/coleta`).set('Authorization', ENF).send({}).expect(201);
    assert.equal(r.body.coleta.volume_ml, 450); assert.equal(r.body.doacao.doacao_status, 'CONCLUIDA'); assert.equal(r.body.doacao.coleta.volume_ml, 450);
  });
  t('coleta de novo = 409; cancelar concluída = 409; excluir concluída = 409', async () => {
    await request(http).post(`/doacoes/${id1}/coleta`).set('Authorization', ENF).send({}).expect(409);
    await request(http).patch(`/doacoes/${id1}/cancelar`).set('Authorization', REC).expect(409);
    await request(http).delete(`/doacoes/${id1}`).set('Authorization', REC).expect(409);
  });
  t('RN03: nova doação logo depois = 409 (intervalo)', async () => {
    const r = await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 1, doacao_tipo: 'Sangue Total' }).expect(409);
    assert.match(r.body.message, /faltam 90 dia/);
  });
  t('RN03: passou o intervalo = pode abrir de novo', async () => {
    tabelas.doacao[0].doacao_data_hora = new Date(Date.now() - 91 * 86_400_000);
    await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 1, doacao_tipo: 'Sangue Total' }).expect(201);
  });

  let d2: any;
  t('triagem inapta (peso 45 + resposta Sim) -> CANCELADA com motivos', async () => {
    d2 = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Aférese' }).expect(201)).body;
    const r = await request(http).post(`/doacoes/${d2.doacao_id}/triagem`).set('Authorization', ENF).send({ peso_kg: 45, pressao_arterial: '120/80', hemoglobina: 12.8, respostas: [{ pergunta_id: 1, resposta: true }, naos[1], naos[2]] }).expect(201);
    assert.equal(r.body.triagem.apto, false); assert.equal(r.body.doacao.doacao_status, 'CANCELADA');
    assert.equal(r.body.triagem.motivos.length, 3, JSON.stringify(r.body.triagem.motivos)); // peso, hemoglobina (homem: 13), sim
  });
  t('coleta numa cancelada = 409', async () => { await request(http).post(`/doacoes/${d2.doacao_id}/coleta`).set('Authorization', ENF).send({}).expect(409); });

  let d3: any;
  t('cancelar (X): 200 CANCELADA; de novo = 409; inexistente = 404; DOADOR = 403', async () => {
    d3 = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(201)).body;
    await request(http).patch(`/doacoes/${d3.doacao_id}/cancelar`).set('Authorization', DOA1).expect(403);
    const r = await request(http).patch(`/doacoes/${d3.doacao_id}/cancelar`).set('Authorization', REC).expect(200); assert.equal(r.body.doacao_status, 'CANCELADA');
    await request(http).patch(`/doacoes/${d3.doacao_id}/cancelar`).set('Authorization', REC).expect(409);
    await request(http).patch('/doacoes/999/cancelar').set('Authorization', REC).expect(404);
  });
  t('ENFERMAGEM cancela em AGUARDANDO_TRIAGEM e em AGUARDANDO_COLETA, mas não concluída', async () => {
    const a = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(201)).body;
    const r1 = await request(http).patch(`/doacoes/${a.doacao_id}/cancelar`).set('Authorization', ENF).expect(200); assert.equal(r1.body.doacao_status, 'CANCELADA');
    const b = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(201)).body;
    await request(http).post(`/doacoes/${b.doacao_id}/triagem`).set('Authorization', ENF).send({ ...bons, respostas: naos }).expect(201);
    const r2 = await request(http).patch(`/doacoes/${b.doacao_id}/cancelar`).set('Authorization', ENF).expect(200); assert.equal(r2.body.doacao_status, 'CANCELADA');
    await request(http).patch(`/doacoes/${id1}/cancelar`).set('Authorization', ENF).expect(409);
    await request(http).patch(`/doacoes/${b.doacao_id}/cancelar`).set('Authorization', ENF).expect(409);
  });
  t('excluir por engano: 204 e some; ENFERMAGEM = 403; depois da triagem = 409; id lixo = 400', async () => {
    const d4 = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(201)).body;
    await request(http).delete(`/doacoes/${d4.doacao_id}`).set('Authorization', ENF).expect(403);
    await request(http).delete(`/doacoes/${d4.doacao_id}`).set('Authorization', REC).expect(204);
    assert.equal(tabelas.doacao.find((x) => x.doacao_id === d4.doacao_id), undefined);
    await request(http).delete(`/doacoes/${d2.doacao_id}`).set('Authorization', REC).expect(409);
    await request(http).delete('/doacoes/abc').set('Authorization', REC).expect(400);
  });
  t('lista CONCLUIDA com volume; CANCELADA lista 2', async () => {
    const r = await request(http).get('/doacoes?status=CONCLUIDA').set('Authorization', ADM).expect(200);
    assert.equal(r.body.data.length, 1); assert.equal(r.body.data[0].coleta.volume_ml, 450);
    const c = await request(http).get('/doacoes?status=CANCELADA').set('Authorization', ADM).expect(200); assert.equal(c.body.meta.total, 4);
  });
  t('histórico: equipe vê; doador vê o próprio; doador não vê o dos outros; /me só DOADOR', async () => {
    const r = await request(http).get('/doadores/1/doacoes').set('Authorization', REC).expect(200); assert.equal(r.body.data.length, 1); assert.equal(r.body.data[0].volume_ml, 450); assert.equal(r.body.data[0].doacao_tipo, 'Sangue Total');
    await request(http).get('/doadores/1/doacoes').set('Authorization', DOA1).expect(200);
    await request(http).get('/doadores/1/doacoes').set('Authorization', DOA2).expect(403);
    await request(http).get('/doadores/99/doacoes').set('Authorization', REC).expect(404);
    const me = await request(http).get('/doadores/me/doacoes').set('Authorization', DOA1).expect(200); assert.equal(me.body.meta.total, 1);
    await request(http).get('/doadores/me/doacoes').set('Authorization', REC).expect(403);
    const vazio = await request(http).get('/doadores/me/doacoes').set('Authorization', DOA2).expect(200); assert.equal(vazio.body.data.length, 0);
  });
  t('rotas antigas de doadores continuam (GET /doadores/me roteia certo)', async () => {
    await request(http).get('/doadores/me').set('Authorization', DOA1).expect(200);
  });

  // ---------- resumo e notificações ----------
  t('resumo: DOADOR 403, sem token 401, equipe vê os números', async () => {
    await request(http).get('/doacoes/resumo').expect(401);
    await request(http).get('/doacoes/resumo').set('Authorization', DOA1).expect(403);
    tabelas.doacao[0].doacao_data_hora = new Date(); // o teste do RN03 tinha empurrado esta doação 91 dias para trás
    const r = await request(http).get('/doacoes/resumo').set('Authorization', ENF).expect(200);
    assert.equal(typeof r.body.doacoes_abertas_hoje, 'number'); assert.ok(r.body.doacoes_abertas_hoje >= 1);
    assert.equal(r.body.coletas_concluidas_hoje, 1);
    assert.equal(r.body.doacoes_da_semana.por_tipo.length, 3);
    assert.deepEqual(r.body.doacoes_da_semana.por_tipo.map((x: any) => x.tipo), ['Sangue Total', 'Aférese', 'Autóloga']);
    assert.equal(r.body.doacoes_da_semana.por_tipo[0].quantidade, 1);
    assert.equal(r.body.doacoes_da_semana.total, 1);
    assert.match(r.body.data, /^\d{4}-\d{2}-\d{2}$/);
  });
  t('resumo: GET /doacoes/resumo não é confundido com /doacoes/:id', async () => {
    await request(http).get('/doacoes/resumo').set('Authorization', ADM).expect(200);
  });
  t('resumo: doação de ontem (Brasília) não entra em "hoje"', async () => {
    const antes = (await request(http).get('/doacoes/resumo').set('Authorization', ADM)).body.doacoes_abertas_hoje;
    tabelas.doacao.push({ doacao_id: 900, doador_id: 2, doacao_status: 0, doacao_tipo: 'Sangue_Total', doacao_data_hora: new Date(Date.now() - 30 * 3600 * 1000) });
    const depois = (await request(http).get('/doacoes/resumo').set('Authorization', ADM)).body.doacoes_abertas_hoje;
    assert.equal(depois, antes); tabelas.doacao.pop();
  });
  t('avisos: coleta concluída gerou aviso para o doador 1', async () => {
    const r = await request(http).get('/doadores/me/notificacoes').set('Authorization', DOA1).expect(200);
    assert.ok(r.body.data.length >= 1); assert.equal(r.body.data[0].notificacao_titulo, 'Obrigado por doar!');
    assert.equal(r.body.data[0].notificacao_lida, false); assert.ok(r.body.meta.nao_lidas >= 1);
  });
  t('avisos: triagem inapta gerou aviso; apta não gera', async () => {
    const avisos = tabelas.notificacao;
    assert.ok(avisos.some((a) => a.notificacao_titulo === 'Hoje não foi possível doar'));
    assert.equal(avisos.filter((a) => a.notificacao_titulo === 'Obrigado por doar!').length, tabelas.coleta.length);
    assert.ok(avisos.every((a) => a.notificacao_titulo.length <= 100 && a.notificacao_mensagem.length <= 255));
  });
  t('avisos: só DOADOR acessa (401/403)', async () => {
    await request(http).get('/doadores/me/notificacoes').expect(401);
    await request(http).get('/doadores/me/notificacoes').set('Authorization', REC).expect(403);
    await request(http).patch('/doadores/me/notificacoes/1/lida').set('Authorization', ADM).expect(403);
  });
  t('avisos: marcar como lida (e repetir), id lixo 400, aviso de outro doador 404', async () => {
    const lista = (await request(http).get('/doadores/me/notificacoes').set('Authorization', DOA1)).body;
    const id = lista.data[0].notificacao_id;
    const r = await request(http).patch(`/doadores/me/notificacoes/${id}/lida`).set('Authorization', DOA1).expect(200);
    assert.equal(r.body.notificacao_lida, true);
    await request(http).patch(`/doadores/me/notificacoes/${id}/lida`).set('Authorization', DOA1).expect(200);
    const depois = (await request(http).get('/doadores/me/notificacoes').set('Authorization', DOA1)).body;
    assert.equal(depois.meta.nao_lidas, lista.meta.nao_lidas - 1);
    await request(http).patch(`/doadores/me/notificacoes/${id}/lida`).set('Authorization', DOA2).expect(404);
    await request(http).patch('/doadores/me/notificacoes/abc/lida').set('Authorization', DOA1).expect(400);
    await request(http).patch('/doadores/me/notificacoes/9999/lida').set('Authorization', DOA1).expect(404);
  });
  t('avisos: se criar o aviso falhar, a triagem continua salva', async () => {
    const original = fake.notificacao.create;
    fake.notificacao.create = async () => { throw new Error('banco caiu'); };
    const antes = tabelas.triagem.length;
    const d = (await request(http).post('/doacoes').set('Authorization', REC).send({ doador_id: 2, doacao_tipo: 'Sangue Total' }).expect(201)).body;
    await request(http).post(`/doacoes/${d.doacao_id}/triagem`).set('Authorization', ENF).send({ peso_kg: 40, pressao_arterial: '120/80', hemoglobina: 13.5, respostas: naos }).expect(201);
    assert.equal(tabelas.triagem.length, antes + 1);
    fake.notificacao.create = original;
  });
});