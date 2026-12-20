import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_STORAGE_KEY,
  CORRUPT_STORAGE_KEY,
  CURRENT_SCHEMA_VERSION,
  PRE_RESTORE_STORAGE_KEY,
  STORAGE_KEY,
  StorageAdapter,
  buildExportPayload,
  createStateBackup,
  detectExternalStorageChange,
  executeBackupRestore,
  loadBoardState,
  readLatestBackup,
  recoverStateFromBackup,
  saveBoardState,
} from './storage';

function createMemoryStorage(initial: Record<string, string> = {}): StorageAdapter & {
  dump: () => Record<string, string>;
} {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key)! : null),
    setItem: (key, value) => {
      data.set(key, String(value));
    },
    removeItem: (key) => {
      data.delete(key);
    },
    dump: () => Object.fromEntries(data.entries()),
  };
}

describe('Organiza — proteção e integridade da persistência local', () => {
  it('1. JSON inválido preserva conteúdo original, cria cópia corrupt e bloqueia auto-save', () => {
    const broken = '{ "columns": [ invalid json';
    const storage = createMemoryStorage({ [STORAGE_KEY]: broken });

    const result = loadBoardState({ storage });

    assert.equal(result.status, 'corrupt');
    assert.equal(result.canPersist, false);
    assert.equal(result.shouldPersistAfterHydration, false);
    assert.equal(result.preservedRaw, broken);
    assert.ok(result.error && result.error.length > 0);
    // Conteúdo original na chave principal permanece intacto
    assert.equal(storage.getItem(STORAGE_KEY), broken);
    // Cópia de segurança foi preservada na chave de corrupção
    const preserved = JSON.parse(storage.getItem(CORRUPT_STORAGE_KEY) || '{}');
    assert.equal(preserved.raw, broken);
  });

  it('2. Estado vazio retorna seed v1 sem sobrescrever automaticamente', () => {
    const storage = createMemoryStorage();

    const result = loadBoardState({ storage });

    assert.equal(result.status, 'empty');
    assert.equal(result.isHydrated, true);
    assert.equal(result.canPersist, true);
    assert.equal(result.shouldPersistAfterHydration, false);
    assert.equal(result.state.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.ok(result.state.columns.length >= 1);
    assert.equal(result.state.columns.filter((c) => c.isCompletion).length, 1);
    assert.equal(storage.getItem(STORAGE_KEY), null);
  });

  it('3. Estado legado (sem schemaVersion) cria backup antes de migrar para v1', () => {
    const legacyPayload = {
      boardName: 'Quadro legado',
      columns: [
        { id: 'c1', title: 'Pendente', position: 0, isCompletion: false, isCollapsed: false, accentColor: '#64748B' },
        { id: 'c2', title: 'Feito', position: 1, isCompletion: true, isCollapsed: false, accentColor: '#10B981' },
      ],
      tasks: [
        {
          id: 't1',
          title: 'Tarefa antiga',
          columnId: 'c1',
          position: 0,
          priority: 'alta',
        },
      ],
      theme: 'dark',
    };
    const raw = JSON.stringify(legacyPayload);
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.equal(result.status, 'migrated');
    assert.equal(result.migratedFromVersion, 0);
    assert.equal(result.canPersist, true);
    assert.equal(result.shouldPersistAfterHydration, true);
    assert.equal(result.state.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(result.state.boardName, 'Quadro legado');
    assert.equal(result.state.theme, 'dark');
    assert.equal(result.state.tasks.length, 1);
    assert.equal(result.backupAvailable, true);

    const backup = readLatestBackup(storage);
    assert.ok(backup);
    assert.equal(backup.reason, 'pre-migration');
    assert.equal(backup.raw, raw);
  });

  it('4. Tarefas com campos opcionais ausentes são recuperadas sem descarte', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Concluído', position: 1, isCompletion: true },
      ],
      tasks: [
        {
          id: 't_min',
          title: 'Somente título',
          columnId: 'c1',
        },
        {
          id: 't_nulls',
          title: 'Campos nulos',
          columnId: 'c2',
          description: null,
          tags: null,
          checklist: null,
          comments: null,
          history: null,
          dueDate: 'data-invalida',
        },
      ],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.equal(result.canPersist, true);
    assert.equal(result.state.tasks.length, 2);

    const t1 = result.state.tasks.find((t) => t.id === 't_min')!;
    assert.equal(t1.description, '');
    assert.equal(t1.priority, 'media');
    assert.deepEqual(t1.tags, []);
    assert.deepEqual(t1.checklist, []);
    assert.deepEqual(t1.comments, []);
    assert.deepEqual(t1.history, []);
    assert.equal(t1.dueDate, null);
    assert.equal(t1.isArchived, false);

    const t2 = result.state.tasks.find((t) => t.id === 't_nulls')!;
    assert.equal(t2.dueDate, null);
    assert.ok(t2.completedAt !== null, 'tarefa em coluna de conclusão deve ter completedAt');
    assert.ok(result.warnings.some((w) => w.includes('Prazo inválido')));
  });

  it('5. Prioridade inválida é normalizada para "media" com aviso', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Feito', position: 1, isCompletion: true },
      ],
      tasks: [
        {
          id: 't1',
          title: 'Prioridade desconhecida',
          columnId: 'c1',
          position: 0,
          priority: 'critica_inexistente',
        },
      ],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.equal(result.status, 'recovered');
    assert.equal(result.state.tasks[0].priority, 'media');
    assert.ok(result.warnings.some((w) => w.includes('prioridade inválida')));
  });

  it('6. Colunas com IDs duplicados são deduplicadas preservando os registros', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'col_dup', title: 'Primeira', position: 0, isCompletion: false },
        { id: 'col_dup', title: 'Segunda', position: 1, isCompletion: true },
      ],
      tasks: [{ id: 't1', title: 'Na primeira', columnId: 'col_dup', position: 0 }],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.equal(result.state.columns.length, 2);
    const ids = new Set(result.state.columns.map((c) => c.id));
    assert.equal(ids.size, 2);
    assert.ok(result.warnings.some((w) => w.includes('ID duplicado')));
    assert.equal(result.state.tasks[0].columnId, 'col_dup');
  });

  it('7. Coluna de conclusão ausente ou duplicada resulta em exatamente uma coluna', () => {
    const noCompletion = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Final', position: 1, isCompletion: false },
      ],
      tasks: [],
    });
    const resNone = loadBoardState({ storage: createMemoryStorage({ [STORAGE_KEY]: noCompletion }) });
    const doneColsNone = resNone.state.columns.filter((c) => c.isCompletion);
    assert.equal(doneColsNone.length, 1);
    assert.equal(doneColsNone[0].id, 'c2');
    assert.ok(resNone.warnings.some((w) => w.includes('Nenhuma coluna de conclusão')));

    const multiCompletion = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c1', title: 'Revisado', position: 0, isCompletion: true },
        { id: 'c2', title: 'Concluído', position: 1, isCompletion: true },
      ],
      tasks: [],
    });
    const resMulti = loadBoardState({ storage: createMemoryStorage({ [STORAGE_KEY]: multiCompletion }) });
    const doneColsMulti = resMulti.state.columns.filter((c) => c.isCompletion);
    assert.equal(doneColsMulti.length, 1);
    assert.equal(doneColsMulti[0].id, 'c1');
    assert.ok(resMulti.warnings.some((w) => w.includes('Múltiplas colunas de conclusão')));
  });

  it('8. Tarefas órfãs são realocadas para coluna válida sem perda', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c_open', title: 'Backlog', position: 0, isCompletion: false },
        { id: 'c_done', title: 'Feito', position: 1, isCompletion: true },
      ],
      tasks: [
        { id: 't_orphan', title: 'Sem coluna', columnId: 'col_inexistente', position: 0 },
      ],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.equal(result.state.tasks.length, 1);
    assert.equal(result.state.tasks[0].columnId, 'c_open');
    assert.ok(result.warnings.some((w) => w.includes('colunas inexistentes')));
  });

  it('9. Posições duplicadas de colunas e tarefas são normalizadas em sequência contígua', () => {
    const raw = JSON.stringify({
      schemaVersion: 1,
      columns: [
        { id: 'c1', title: 'Um', position: 5, isCompletion: false },
        { id: 'c2', title: 'Dois', position: 5, isCompletion: true },
      ],
      tasks: [
        { id: 't1', title: 'Primeira', columnId: 'c1', position: 2 },
        { id: 't2', title: 'Segunda', columnId: 'c1', position: 2 },
        { id: 't3', title: 'Terceira', columnId: 'c1', position: -4 },
      ],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: raw });

    const result = loadBoardState({ storage });

    assert.deepEqual(
      result.state.columns.map((c) => c.position),
      [0, 1]
    );
    const ordered = result.state.tasks
      .filter((t) => t.columnId === 'c1')
      .sort((a, b) => a.position - b.position);
    assert.deepEqual(
      ordered.map((t) => [t.id, t.position]),
      [
        ['t3', 0],
        ['t1', 1],
        ['t2', 2],
      ]
    );
    assert.ok(result.warnings.some((w) => w.includes('Posições duplicadas')));
  });

  it('10. Falha durante a migração preserva payload original, cria backup e bloqueia auto-save', () => {
    const legacyRaw = JSON.stringify({
      boardName: 'Meu quadro',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [{ id: 't1', title: 'Importante', columnId: 'c1', position: 0 }],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: legacyRaw });

    const result = loadBoardState({
      storage,
      migrate: () => {
        throw new Error('Falha simulada de migração');
      },
    });

    assert.equal(result.status, 'error');
    assert.equal(result.canPersist, false);
    assert.equal(result.shouldPersistAfterHydration, false);
    assert.equal(result.preservedRaw, legacyRaw);
    assert.equal(storage.getItem(STORAGE_KEY), legacyRaw);

    const backup = readLatestBackup(storage);
    assert.ok(backup);
    assert.equal(backup.raw, legacyRaw);
    assert.equal(backup.reason, 'pre-migration');

    const corrupt = JSON.parse(storage.getItem(CORRUPT_STORAGE_KEY) || '{}');
    assert.equal(corrupt.raw, legacyRaw);
  });

  it('11. Recuperação a partir de backup restaura e sanitiza os dados corretamente', () => {
    const originalRaw = JSON.stringify({
      boardName: 'Backup válido',
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Feito', position: 1, isCompletion: true },
      ],
      tasks: [
        {
          id: 't_saved',
          title: 'Tarefa salva no backup',
          columnId: 'c1',
          position: 0,
          priority: 'urgente',
        },
      ],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: 'corrompido' });
    assert.equal(createStateBackup(originalRaw, 'pre-reset', storage), true);
    assert.ok(storage.getItem(BACKUP_STORAGE_KEY));

    const recovery = recoverStateFromBackup(storage);
    assert.equal(recovery.ok, true);
    assert.ok(recovery.state);
    assert.equal(recovery.state.boardName, 'Backup válido');
    assert.equal(recovery.state.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(recovery.state.tasks.length, 1);
    assert.equal(recovery.state.tasks[0].id, 't_saved');
    assert.equal(recovery.backupMeta?.reason, 'pre-reset');

    const saved = saveBoardState(recovery.state, storage);
    assert.equal(saved.ok, true);
    const reloaded = loadBoardState({ storage });
    assert.equal(reloaded.status, 'ok');
    assert.equal(reloaded.state.boardName, 'Backup válido');
  });

  it('12. Versão futura incompatível preserva original sem sobrescrever', () => {
    const futureRaw = JSON.stringify({
      schemaVersion: 99,
      boardName: 'Futuro',
      columns: [],
      tasks: [],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: futureRaw });

    const result = loadBoardState({ storage });

    assert.equal(result.status, 'incompatible');
    assert.equal(result.canPersist, false);
    assert.equal(result.preservedRaw, futureRaw);
    assert.equal(storage.getItem(STORAGE_KEY), futureRaw);
  });

  it('13. Restauração de backup válido preserva estado atual em chave separada e mantém backup intacto', () => {
    const currentRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Estado atual',
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Feito', position: 1, isCompletion: true },
      ],
      tasks: [{ id: 't_now', title: 'Atual', columnId: 'c1', position: 0 }],
    });
    const backupPayload = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Quadro do backup',
      columns: [
        { id: 'c1', title: 'A fazer', position: 0, isCompletion: false },
        { id: 'c2', title: 'Feito', position: 1, isCompletion: true },
      ],
      tasks: [{ id: 't_bkp', title: 'Recuperada', columnId: 'c1', position: 0 }],
    });
    const storage = createMemoryStorage({ [STORAGE_KEY]: currentRaw });
    assert.equal(createStateBackup(backupPayload, 'pre-reset', storage), true);
    const originalBackupEntry = storage.getItem(BACKUP_STORAGE_KEY);

    const result = executeBackupRestore(storage);

    assert.equal(result.ok, true);
    assert.equal(result.previousStatePreserved, true);
    assert.equal(result.state?.boardName, 'Quadro do backup');
    assert.equal(result.state?.tasks[0].id, 't_bkp');

    // Estado anterior preservado separadamente
    const preRestore = JSON.parse(storage.getItem(PRE_RESTORE_STORAGE_KEY) || '{}');
    assert.equal(preRestore.raw, currentRaw);
    assert.equal(preRestore.reason, 'pre-restore');

    // Backup original não foi sobrescrito
    assert.equal(storage.getItem(BACKUP_STORAGE_KEY), originalBackupEntry);

    // Chave principal agora contém o estado restaurado
    const reloaded = loadBoardState({ storage });
    assert.equal(reloaded.status, 'ok');
    assert.equal(reloaded.state.boardName, 'Quadro do backup');
  });

  it('14. Backup inválido é rejeitado sem sobrescrever dados válidos atuais', () => {
    const validRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Dados válidos atuais',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [{ id: 't_keep', title: 'Manter esta tarefa', columnId: 'c1', position: 0 }],
    });
    const storage = createMemoryStorage({
      [STORAGE_KEY]: validRaw,
      [BACKUP_STORAGE_KEY]: JSON.stringify({
        schemaVersion: 1,
        savedAt: new Date().toISOString(),
        reason: 'pre-reset',
        raw: '{ json quebrado',
      }),
    });

    const result = executeBackupRestore(storage);

    assert.equal(result.ok, false);
    assert.equal(result.state, null);
    assert.ok(result.error && result.error.length > 0);
    assert.equal(storage.getItem(STORAGE_KEY), validRaw);
    assert.equal(storage.getItem(PRE_RESTORE_STORAGE_KEY), null);
  });

  it('15. Falha durante preservação pré-restauração ou gravação aborta sem corromper dados atuais', () => {
    const currentRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Atual seguro',
      columns: [{ id: 'c1', title: 'Única', position: 0, isCompletion: true }],
      tasks: [],
    });
    const backupRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Backup válido',
      columns: [{ id: 'c1', title: 'Única', position: 0, isCompletion: true }],
      tasks: [],
    });

    // Caso A: falha ao salvar PRE_RESTORE_STORAGE_KEY
    const dataA = new Map<string, string>([
      [STORAGE_KEY, currentRaw],
      [
        BACKUP_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          savedAt: new Date().toISOString(),
          reason: 'pre-reset',
          raw: backupRaw,
        }),
      ],
    ]);
    const failPreRestore: StorageAdapter = {
      getItem: (k) => dataA.get(k) ?? null,
      setItem: (k, v) => {
        if (k === PRE_RESTORE_STORAGE_KEY) {
          throw new Error('QuotaExceededError');
        }
        dataA.set(k, v);
      },
      removeItem: (k) => {
        dataA.delete(k);
      },
    };
    const resA = executeBackupRestore(failPreRestore);
    assert.equal(resA.ok, false);
    assert.equal(resA.previousStatePreserved, false);
    assert.equal(dataA.get(STORAGE_KEY), currentRaw);

    // Caso B: falha ao gravar STORAGE_KEY
    const dataB = new Map<string, string>([
      [STORAGE_KEY, currentRaw],
      [
        BACKUP_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          savedAt: new Date().toISOString(),
          reason: 'pre-reset',
          raw: backupRaw,
        }),
      ],
    ]);
    const failMainWrite: StorageAdapter = {
      getItem: (k) => dataB.get(k) ?? null,
      setItem: (k, v) => {
        if (k === STORAGE_KEY) {
          throw new Error('QuotaExceededError');
        }
        dataB.set(k, v);
      },
      removeItem: (k) => {
        dataB.delete(k);
      },
    };
    const resB = executeBackupRestore(failMainWrite);
    assert.equal(resB.ok, false);
    assert.equal(resB.previousStatePreserved, true);
    assert.equal(dataB.get(STORAGE_KEY), currentRaw);
    assert.ok(dataB.get(PRE_RESTORE_STORAGE_KEY));
  });

  it('16. Alteração externa válida sem mudanças locais atualiza estado; payload idêntico é ignorado', () => {
    const baseRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Versão A',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [],
    });
    const externalRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Versão B (outra aba)',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [{ id: 't_ext', title: 'Criada em outra aba', columnId: 'c1', position: 0 }],
    });

    const same = detectExternalStorageChange({
      newRaw: baseRaw,
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: true,
    });
    assert.equal(same.type, 'none');

    const updated = detectExternalStorageChange({
      newRaw: externalRaw,
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: true,
    });
    assert.equal(updated.type, 'updated');
    if (updated.type === 'updated') {
      assert.equal(updated.state.boardName, 'Versão B (outra aba)');
      assert.equal(updated.state.tasks.length, 1);
      assert.equal(updated.raw, externalRaw);
    }
  });

  it('17. Conflito entre abas é detectado quando há edições locais, modo protegido, remoção ou corrupção externa', () => {
    const baseRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Base',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [],
    });
    const externalRaw = JSON.stringify({
      schemaVersion: 1,
      boardName: 'Outra aba',
      columns: [{ id: 'c1', title: 'A fazer', position: 0, isCompletion: true }],
      tasks: [],
    });

    const conflictLocal = detectExternalStorageChange({
      newRaw: externalRaw,
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: true,
      canPersist: true,
    });
    assert.equal(conflictLocal.type, 'conflict');
    if (conflictLocal.type === 'conflict') {
      assert.equal(conflictLocal.externalState?.boardName, 'Outra aba');
    }

    const conflictProtected = detectExternalStorageChange({
      newRaw: externalRaw,
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: false,
    });
    assert.equal(conflictProtected.type, 'conflict');

    const conflictRemoved = detectExternalStorageChange({
      newRaw: null,
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: true,
    });
    assert.equal(conflictRemoved.type, 'conflict');
    if (conflictRemoved.type === 'conflict') {
      assert.equal(conflictRemoved.externalState, null);
    }

    const conflictCorrupt = detectExternalStorageChange({
      newRaw: '{corrompido',
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: true,
    });
    assert.equal(conflictCorrupt.type, 'conflict');
    if (conflictCorrupt.type === 'conflict') {
      assert.equal(conflictCorrupt.externalState, null);
    }

    const conflictFuture = detectExternalStorageChange({
      newRaw: JSON.stringify({ schemaVersion: 99, columns: [], tasks: [] }),
      lastKnownSavedRaw: baseRaw,
      hasLocalChanges: false,
      canPersist: true,
    });
    assert.equal(conflictFuture.type, 'conflict');
    if (conflictFuture.type === 'conflict') {
      assert.equal(conflictFuture.externalState, null);
    }
  });

  it('18. Exportação JSON inclui schemaVersion, exportedAt e mantém compatibilidade de leitura', () => {
    const storage = createMemoryStorage();
    const initial = loadBoardState({ storage });

    const exported = buildExportPayload(initial.state);
    assert.equal(exported.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.ok(typeof exported.exportedAt === 'string' && !Number.isNaN(Date.parse(exported.exportedAt)));
    assert.equal(exported.boardName, initial.state.boardName);
    assert.equal(exported.columns.length, initial.state.columns.length);
    assert.equal(exported.tasks.length, initial.state.tasks.length);
    assert.equal(exported.tags.length, initial.state.tags.length);

    // Round-trip de compatibilidade com loadBoardState
    const roundTripStorage = createMemoryStorage({
      [STORAGE_KEY]: JSON.stringify(exported),
    });
    const reloaded = loadBoardState({ storage: roundTripStorage });
    assert.equal(reloaded.status, 'ok');
    assert.equal(reloaded.canPersist, true);
    assert.equal(reloaded.state.boardName, initial.state.boardName);
    assert.equal(reloaded.state.tasks.length, initial.state.tasks.length);
  });
});
