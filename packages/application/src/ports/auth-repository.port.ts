export interface AuthMemberRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly fullName: string | null;
  readonly passwordHash: string | null;
  readonly role: string;
  readonly status: string;
  readonly emailVerifiedAt?: string | null;
  readonly failedLoginAttempts?: number;
  readonly lockedUntil?: string | null;
  readonly googleSub?: string | null;
}

export interface CreatedWorkspaceResult {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly role: string;
  };
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
  };
  readonly defaultClient: {
    readonly id: string;
    readonly ingestionAlias: string;
  };
}

export interface WorkspaceContextResult {
  readonly tenant: {
    readonly id: string;
    readonly name: string;
    readonly slug: string;
    readonly plan_code: string;
  } | null;
  readonly clients: Array<{
    readonly id: string;
    readonly display_name: string;
    readonly ingestion_alias: string;
    readonly default_currency: string;
  }>;
}

export interface AuthRepositoryPort {
  findMemberByEmail(email: string): Promise<AuthMemberRecord | null>;
  findMemberByGoogleSub(googleSub: string): Promise<AuthMemberRecord | null>;
  createTenantWorkspace(input: {
    firmName: string;
    fullName: string;
    email: string;
    passwordHash: string;
  }): Promise<CreatedWorkspaceResult>;
  createGoogleWorkspace(input: {
    firmName: string;
    fullName: string;
    email: string;
    googleSub: string;
  }): Promise<CreatedWorkspaceResult>;
  linkGoogleAccount(membershipId: string, googleSub: string): Promise<void>;
  getWorkspaceContext(tenantId: string, membershipId: string): Promise<WorkspaceContextResult>;
  updatePasswordHash(membershipId: string, passwordHash: string): Promise<void>;
}
