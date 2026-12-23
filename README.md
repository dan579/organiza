# Organiza

Aplicação de organização pessoal e gerenciamento de tarefas, construída como produto SaaS em desenvolvimento ativo.

O Organiza centraliza tarefas, prioridades, prazos e produtividade em um quadro Kanban simples de usar — com uma arquitetura pensada para confiabilidade dos dados e evolução para persistência em nuvem.

> **Estado atual:** desenvolvimento incremental, etapa A06.4.4 concluída. A aplicação funciona com persistência local robusta (demonstração pública isolada). A modelagem relacional definitiva já está pronta: **20 migrations** em `supabase/migrations/` (tabelas, constraints, triggers de integridade, índices, RLS e privilégios) e **30 RPCs públicas** de mutação, com os contratos TypeScript alinhados ao catálogo PostgreSQL em `src/repositories/supabaseContracts.ts`. A próxima etapa é o adaptador Supabase (`SupabaseRepository`) e a validação em ambiente Supabase real.

## O produto

- **Quadro Kanban** com colunas personalizáveis (A fazer, Em andamento, Em revisão, Concluído), drag-and-drop, prioridades, prazos, etiquetas, arquivamento e restauração.
- **Detalhamento de tarefas** em modal: descrição, checklist, comentários, histórico de alterações e datas do ciclo de vida.
- **Minhas tarefas** com filtros (pendentes, atrasadas, por prioridade, por etiqueta), pesquisa e ordenação.
- **Visão geral** com indicadores do quadro e atividades recentes.
- **Relatórios** de produtividade por período, com exportação em CSV.
- **Configurações** de tema (claro/escuro), barra lateral e etiquetas.
- Interface responsiva (desktop, tablet e celular), com acessibilidade: navegação por teclado, controle de foco em diálogos e atalhos.

Dois modos de utilização estão previstos: **demonstração pública** (dados fictícios, isolada, sem conta) e **conta pessoal** gratuita com quadro individual e dados isolados por usuário.

Fora do escopo da V1, por decisão de produto: equipes, colaboração, múltiplos quadros, chat, anexos e planos pagos.

## Stack

- **React 19 + TypeScript + Vite**
- **Tailwind CSS 4** e **Lucide** (ícones), tipografia Inter
- Persistência atual: **LocalStorage** atrás de uma camada de repositório própria
- Persistência futura: **Supabase** (Auth, PostgreSQL, RLS) — schema, RLS e RPCs já modelados em migrations; adaptador em desenvolvimento
- Testes automatizados com Vitest

## Arquitetura

A aplicação é organizada em camadas com responsabilidades separadas, para que a troca da persistência local pela nuvem não exija reconstruir a interface:

- **Interface** — componentes e views (Kanban, visão geral, tarefas, relatórios, configurações). Não conhecem detalhes de armazenamento.
- **Estado** — `useOrganizaStore` coordena dados, operações, preferências e estados de erro/recuperação, com retornos de mutação honestos (`applied` / `noop` / `failed`).
- **Regras de negócio** — `src/utils/boardOps.ts`: operações puras do quadro (mover, reordenar, arquivar, etiquetas, exclusão segura de colunas), sem dependência de LocalStorage ou Supabase.
- **Persistência** — `src/repositories/`: contratos (`BoardRepository`, `UserPreferencesRepository`) e implementações locais, com controle de revisão (`expectedRevision`) para detectar alterações concorrentes.
- **Controle de persistência** — `boardPersistenceController`: hidratação, fila sequencial de gravação, conflitos entre abas, backup, restauração e recuperação de dados corrompidos.
- **Identidade** — `src/identity/userIdentity.ts`: abstrai o usuário das regras de negócio, preparando a injeção da identidade autenticada sem espalhar dependências do Supabase pelo código.

Outras garantias já implementadas: validação e sanitização na leitura, migração de versões antigas, exportação JSON versionada, UUID v4 em todas as entidades (com migração idempotente de IDs legados) e preferências de interface persistidas separadamente dos dados do quadro.

## Qualidade

O desenvolvimento segue um ciclo de **auditoria → implementação → verificação** a cada etapa, com testes automatizados, checagem de tipos e build de produção.

Na última validação registrada (A06.4.4): **136 testes aprovados**, cross-check 30/30 dos contratos TypeScript com o catálogo PostgreSQL (PGlite), TypeScript sem erros e build de produção concluído. Os relatórios técnicos de cada etapa estão na raiz do repositório (`A06.*.md`).

Limitações conhecidas: drag-and-drop por toque ainda não implementado; etiquetas ainda usam o nome como identificador.

## Roadmap

- [x] Integridade da persistência local (backup, recuperação, conflitos entre abas)
- [x] Integridade das operações Kanban (operações puras, drag-and-drop, histórico)
- [x] Qualidade e arquitetura (acessibilidade, desempenho, retornos de mutação)
- [x] Camada de repositório e separação de preferências
- [x] Identidade desacoplada e UUIDs
- [x] Contrato de mutações granulares (preparação para persistência relacional)
- [x] Modelagem relacional definitiva (boards, columns, tasks, tags, checklists, comentários, histórico, preferências)
- [x] Banco Supabase com migrations e políticas RLS (20 migrations, 30 RPCs públicas, contratos TypeScript alinhados)
- [ ] Autenticação e contas pessoais
- [ ] `SupabaseRepository` (persistência remota atrás dos mesmos contratos)
- [ ] Migração dos dados locais para a conta em nuvem
- [ ] Estabilização e finalização da V1

## Como rodar

```bash
npm install
npm run dev
```

## Autor

**Daniel Santos da Silva** — desenvolvedor de automação e IA aplicada, com base em infraestrutura de TI.

- GitHub: [github.com/dan579](https://github.com/dan579)
- LinkedIn: [linkedin.com/in/santossilvadaniel](https://www.linkedin.com/in/santossilvadaniel)
