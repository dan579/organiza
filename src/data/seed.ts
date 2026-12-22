import { DEMO_USER_IDENTITY, UserActorInfo } from '../identity/userIdentity';
import { BoardState, KanbanColumn, TagDefinition, Task } from '../types';
import { addDaysISO } from '../utils/date';
import { generateUuid, migrateBoardIdsToUuid } from '../utils/id';

export const DEFAULT_COLUMNS: KanbanColumn[] = [
  {
    id: 'col_todo',
    title: 'A fazer',
    position: 0,
    isCompletion: false,
    isCollapsed: false,
    accentColor: '#64748B',
  },
  {
    id: 'col_doing',
    title: 'Em andamento',
    position: 1,
    isCompletion: false,
    isCollapsed: false,
    accentColor: '#2563EB',
  },
  {
    id: 'col_review',
    title: 'Em revisão',
    position: 2,
    isCompletion: false,
    isCollapsed: false,
    accentColor: '#8B5CF6',
  },
  {
    id: 'col_done',
    title: 'Concluído',
    position: 3,
    isCompletion: true,
    isCollapsed: false,
    accentColor: '#10B981',
  },
];

export const DEFAULT_TAGS: TagDefinition[] = [
  { name: 'Trabalho', color: '#2563EB' },
  { name: 'Pessoal', color: '#8B5CF6' },
  { name: 'Finanças', color: '#10B981' },
  { name: 'Saúde', color: '#F59E0B' },
  { name: 'Estudos', color: '#0EA5E9' },
  { name: 'Casa', color: '#64748B' },
];

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

export interface BuildSeedOptions {
  /** Identidade de autoria usada nos comentários/histórico fictícios da demonstração. */
  actor?: UserActorInfo;
  /** Fábrica de UUID opcional para testes determinísticos. */
  uuidFactory?: () => string;
}

export function buildSeedState(options: BuildSeedOptions = {}): BoardState {
  const actor = options.actor ?? DEMO_USER_IDENTITY;
  const uuidFactory = options.uuidFactory ?? generateUuid;
  const tasks: Task[] = [
    {
      id: 'task_1',
      title: 'Revisar orçamento mensal e gastos recorrentes',
      description:
        'Conferir faturas do cartão, assinaturas ativas e separar o valor destinado à reserva de emergência antes do fechamento do mês.',
      columnId: 'col_todo',
      position: 0,
      priority: 'urgente',
      tags: ['Finanças', 'Pessoal'],
      dueDate: addDaysISO(-2),
      checklist: [
        { id: 'ck_1a', text: 'Exportar extrato da conta corrente', completed: true, createdAt: hoursAgo(40) },
        { id: 'ck_1b', text: 'Categorizar despesas da fatura', completed: true, createdAt: hoursAgo(38) },
        { id: 'ck_1c', text: 'Cancelar assinaturas sem uso', completed: false, createdAt: hoursAgo(36) },
        { id: 'ck_1d', text: 'Transferir meta da reserva', completed: false, createdAt: hoursAgo(36) },
      ],
      comments: [
        {
          id: 'cm_1',
          authorName: actor.name,
          authorAvatar: actor.avatar,
          content: 'Identifiquei duas assinaturas antigas que podem ser encerradas hoje ainda.',
          createdAt: hoursAgo(18),
        },
      ],
      history: [
        {
          id: 'hs_1a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(72),
        },
        {
          id: 'hs_1b',
          type: 'priority_changed',
          message: 'Prioridade alterada de "Alta" para "Urgente".',
          actorName: actor.name,
          createdAt: hoursAgo(20),
        },
      ],
      createdAt: hoursAgo(72),
      updatedAt: hoursAgo(18),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_2',
      title: 'Agendar consulta de rotina e exames anuais',
      description:
        'Ligar na clínica para confirmar horários disponíveis no período da manhã e verificar cobertura do plano.',
      columnId: 'col_todo',
      position: 1,
      priority: 'media',
      tags: ['Saúde', 'Pessoal'],
      dueDate: addDaysISO(4),
      checklist: [
        { id: 'ck_2a', text: 'Separar carteira do convênio', completed: true, createdAt: hoursAgo(30) },
        { id: 'ck_2b', text: 'Confirmar horário do hemograma', completed: false, createdAt: hoursAgo(28) },
      ],
      comments: [],
      history: [
        {
          id: 'hs_2a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(50),
        },
      ],
      createdAt: hoursAgo(50),
      updatedAt: hoursAgo(28),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_3',
      title: 'Organizar roteiro de estudos de arquitetura web',
      description:
        'Consolidar anotações sobre design systems, acessibilidade e performance frontend para revisar durante o mês.',
      columnId: 'col_todo',
      position: 2,
      priority: 'baixa',
      tags: ['Estudos'],
      dueDate: addDaysISO(10),
      checklist: [],
      comments: [],
      history: [
        {
          id: 'hs_3a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(96),
        },
      ],
      createdAt: hoursAgo(96),
      updatedAt: hoursAgo(96),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_4',
      title: 'Preparar apresentação trimestral de resultados',
      description:
        'Atualizar indicadores de entregas concluídas, próximos marcos e pontos de atenção com foco em leitura executiva direta.',
      columnId: 'col_doing',
      position: 0,
      priority: 'alta',
      tags: ['Trabalho'],
      dueDate: addDaysISO(0),
      checklist: [
        { id: 'ck_4a', text: 'Coletar métricas de setembro a dezembro', completed: true, createdAt: hoursAgo(48) },
        { id: 'ck_4b', text: 'Montar slides de evolução', completed: true, createdAt: hoursAgo(24) },
        { id: 'ck_4c', text: 'Revisar resumo executivo', completed: false, createdAt: hoursAgo(12) },
      ],
      comments: [
        {
          id: 'cm_4a',
          authorName: actor.name,
          authorAvatar: actor.avatar,
          content: 'Os gráficos principais já estão prontos; falta apenas revisar a conclusão.',
          createdAt: hoursAgo(5),
        },
        {
          id: 'cm_4b',
          authorName: actor.name,
          authorAvatar: actor.avatar,
          content: 'Lembrar de exportar versão em PDF antes da reunião.',
          createdAt: hoursAgo(2),
        },
      ],
      history: [
        {
          id: 'hs_4a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(80),
        },
        {
          id: 'hs_4b',
          type: 'column_moved',
          message: 'Movida de "A fazer" para "Em andamento".',
          actorName: actor.name,
          createdAt: hoursAgo(30),
        },
      ],
      createdAt: hoursAgo(80),
      updatedAt: hoursAgo(2),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_5',
      title: 'Planejar manutenção preventiva do apartamento',
      description:
        'Listar pequenos reparos pendentes na área elétrica, vedação da janela da sala e limpeza dos filtros do ar-condicionado.',
      columnId: 'col_doing',
      position: 1,
      priority: 'media',
      tags: ['Casa', 'Pessoal'],
      dueDate: addDaysISO(6),
      checklist: [
        { id: 'ck_5a', text: 'Fotografar pontos de vedação', completed: true, createdAt: hoursAgo(20) },
        { id: 'ck_5b', text: 'Solicitar dois orçamentos', completed: false, createdAt: hoursAgo(15) },
      ],
      comments: [],
      history: [
        {
          id: 'hs_5a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(42),
        },
        {
          id: 'hs_5b',
          type: 'column_moved',
          message: 'Movida de "A fazer" para "Em andamento".',
          actorName: actor.name,
          createdAt: hoursAgo(16),
        },
      ],
      createdAt: hoursAgo(42),
      updatedAt: hoursAgo(15),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_6',
      title: 'Atualizar portfólio pessoal com novos projetos',
      description:
        'Documentar contexto, desafios e resultados finais dos dois projetos mais recentes com capturas em alta resolução.',
      columnId: 'col_doing',
      position: 2,
      priority: 'baixa',
      tags: ['Trabalho', 'Estudos'],
      dueDate: null,
      checklist: [
        { id: 'ck_6a', text: 'Escrever estudo de caso principal', completed: true, createdAt: hoursAgo(100) },
        { id: 'ck_6b', text: 'Selecionar imagens do layout', completed: false, createdAt: hoursAgo(50) },
      ],
      comments: [],
      history: [
        {
          id: 'hs_6a',
          type: 'created',
          message: 'Tarefa criada na coluna "Em andamento".',
          actorName: actor.name,
          createdAt: hoursAgo(120),
        },
      ],
      createdAt: hoursAgo(120),
      updatedAt: hoursAgo(50),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_7',
      title: 'Validar documento de especificações do Organiza',
      description:
        'Conferir todos os requisitos de navegação, critérios de aprovação do wireframe e consistência das regras de negócio.',
      columnId: 'col_review',
      position: 0,
      priority: 'alta',
      tags: ['Trabalho'],
      dueDate: addDaysISO(1),
      checklist: [
        { id: 'ck_7a', text: 'Revisar estrutura das colunas', completed: true, createdAt: hoursAgo(18) },
        { id: 'ck_7b', text: 'Conferir fluxo de exclusão segura', completed: true, createdAt: hoursAgo(14) },
        { id: 'ck_7c', text: 'Aprovar tokens do modo escuro', completed: false, createdAt: hoursAgo(10) },
      ],
      comments: [
        {
          id: 'cm_7a',
          authorName: actor.name,
          authorAvatar: actor.avatar,
          content: 'Fluxo de edição direta dentro do modal ficou muito prático para uso diário.',
          createdAt: hoursAgo(9),
        },
      ],
      history: [
        {
          id: 'hs_7a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(64),
        },
        {
          id: 'hs_7b',
          type: 'column_moved',
          message: 'Movida de "Em andamento" para "Em revisão".',
          actorName: actor.name,
          createdAt: hoursAgo(12),
        },
      ],
      createdAt: hoursAgo(64),
      updatedAt: hoursAgo(9),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_8',
      title: 'Conferir proposta de renovação do seguro residencial',
      description:
        'Comparar valor anual, franquias e coberturas adicionais antes de confirmar a renovação automática.',
      columnId: 'col_review',
      position: 1,
      priority: 'media',
      tags: ['Finanças', 'Casa'],
      dueDate: addDaysISO(-1),
      checklist: [],
      comments: [],
      history: [
        {
          id: 'hs_8a',
          type: 'created',
          message: 'Tarefa criada na coluna "Em revisão".',
          actorName: actor.name,
          createdAt: hoursAgo(48),
        },
      ],
      createdAt: hoursAgo(48),
      updatedAt: hoursAgo(48),
      completedAt: null,
      isArchived: false,
    },
    {
      id: 'task_9',
      title: 'Definir metas de leitura e estudo para o trimestre',
      description:
        'Selecionar três livros prioritários e reservar blocos fixos de leitura no início da manhã.',
      columnId: 'col_done',
      position: 0,
      priority: 'baixa',
      tags: ['Estudos', 'Pessoal'],
      dueDate: addDaysISO(-4),
      checklist: [
        { id: 'ck_9a', text: 'Escolher títulos principais', completed: true, createdAt: hoursAgo(140) },
        { id: 'ck_9b', text: 'Adicionar horários na agenda', completed: true, createdAt: hoursAgo(120) },
      ],
      comments: [
        {
          id: 'cm_9a',
          authorName: actor.name,
          authorAvatar: actor.avatar,
          content: 'Concluído! Primeiro livro já está separado na mesa de cabeceira.',
          createdAt: hoursAgo(26),
        },
      ],
      history: [
        {
          id: 'hs_9a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(160),
        },
        {
          id: 'hs_9b',
          type: 'column_moved',
          message: 'Movida de "Em revisão" para "Concluído".',
          actorName: actor.name,
          createdAt: hoursAgo(26),
        },
      ],
      createdAt: hoursAgo(160),
      updatedAt: hoursAgo(26),
      completedAt: hoursAgo(26),
      isArchived: false,
    },
    {
      id: 'task_10',
      title: 'Organizar backup anual de documentos e fotos',
      description:
        'Consolidar comprovantes fiscais, contratos digitais e álbuns de viagem em pastas organizadas por ano.',
      columnId: 'col_done',
      position: 1,
      priority: 'media',
      tags: ['Pessoal', 'Finanças'],
      dueDate: addDaysISO(-3),
      checklist: [
        { id: 'ck_10a', text: 'Separar pastas de 2026', completed: true, createdAt: hoursAgo(90) },
        { id: 'ck_10b', text: 'Conferir integridade dos arquivos', completed: true, createdAt: hoursAgo(40) },
      ],
      comments: [],
      history: [
        {
          id: 'hs_10a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(110),
        },
        {
          id: 'hs_10b',
          type: 'column_moved',
          message: 'Movida de "Em andamento" para "Concluído".',
          actorName: actor.name,
          createdAt: hoursAgo(38),
        },
      ],
      createdAt: hoursAgo(110),
      updatedAt: hoursAgo(38),
      completedAt: hoursAgo(38),
      isArchived: false,
    },
    {
      id: 'task_11',
      title: 'Comprar tênis de corrida para treinos leves',
      description: 'Modelo antigo já atingiu o limite de quilometragem. Pesquisa finalizada e compra entregue.',
      columnId: 'col_done',
      position: 2,
      priority: 'baixa',
      tags: ['Saúde'],
      dueDate: addDaysISO(-9),
      checklist: [],
      comments: [],
      history: [
        {
          id: 'hs_11a',
          type: 'created',
          message: 'Tarefa criada na coluna "A fazer".',
          actorName: actor.name,
          createdAt: hoursAgo(220),
        },
        {
          id: 'hs_11b',
          type: 'archived',
          message: 'Tarefa arquivada após conclusão.',
          actorName: actor.name,
          createdAt: hoursAgo(60),
        },
      ],
      createdAt: hoursAgo(220),
      updatedAt: hoursAgo(60),
      completedAt: hoursAgo(100),
      isArchived: true,
    },
  ];

  const rawSeed: BoardState = {
    boardName: 'Meu quadro pessoal',
    columns: DEFAULT_COLUMNS.map((c) => ({ ...c })),
    tasks,
    tags: DEFAULT_TAGS.map((t) => ({ ...t })),
  };
  return migrateBoardIdsToUuid(rawSeed, uuidFactory).state;
}
