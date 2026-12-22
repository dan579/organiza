/**
 * Abstração de identidade do usuário desacoplada de qualquer provedor de autenticação.
 * Futuras integrações (ex.: Supabase Auth) devem fornecer a identidade real por injeção.
 */
export interface UserIdentity {
  /** Identificador único da conta (ou marcador local explícito no modo demonstração). */
  id: string;
  name: string;
  email?: string;
  avatar?: string;
  role?: string;
  /** Verdadeiro apenas para a sessão fictícia de demonstração local. */
  isDemo: boolean;
}

/**
 * Dados mínimos de autoria utilizados pelas regras puras de negócio
 * (comentários e eventos de histórico).
 */
export interface UserActorInfo {
  name: string;
  avatar?: string;
}

/**
 * Identidade fixa usada exclusivamente no modo de demonstração local.
 */
export const DEMO_USER_IDENTITY: UserIdentity = {
  id: 'demo-local-user',
  name: 'Mariana Costa',
  email: 'mariana.demo@organiza.app',
  role: 'Conta de demonstração',
  avatar: '/src/assets/images/avatar_demo_user_1797731209804.jpg',
  isDemo: true,
};
