import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  AuthMemberRecord,
  AuthRepositoryPort,
  CreatedWorkspaceResult,
  WorkspaceContextResult,
} from '@ledgermatch/application';

export class EmailAlreadyExistsError extends Error {
  constructor() {
    super('EMAIL_ALREADY_EXISTS');
    this.name = 'EmailAlreadyExistsError';
  }
}

export class PostgresAuthRepository implements AuthRepositoryPort {
  constructor(private readonly pool: pg.Pool) {}

  async findMemberByEmail(email: string): Promise<AuthMemberRecord | null> {
    const res = await this.pool.query(
      `SELECT id, tenant_id, user_id, email, full_name, password_hash, role, status,
              email_verified_at::text, failed_login_attempts, locked_until::text
       FROM auth_find_member_by_email($1)`,
      [email.toLowerCase()],
    );
    const row = res.rows[0] as
      | {
          id: string;
          tenant_id: string;
          user_id: string;
          email: string;
          full_name: string | null;
          password_hash: string | null;
          role: string;
          status: string;
          email_verified_at: string | null;
          failed_login_attempts: number;
          locked_until: string | null;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name,
      passwordHash: row.password_hash,
      role: row.role,
      status: row.status,
      emailVerifiedAt: row.email_verified_at,
      failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
      lockedUntil: row.locked_until,
    };
  }

  async findMemberByGoogleSub(googleSub: string): Promise<AuthMemberRecord | null> {
    const res = await this.pool.query(
      `SELECT id, tenant_id, user_id, email, full_name, password_hash, role, status,
              email_verified_at::text, failed_login_attempts, locked_until::text, google_sub
       FROM auth_find_member_by_google_sub($1)`,
      [googleSub],
    );
    const row = res.rows[0] as
      | {
          id: string;
          tenant_id: string;
          user_id: string;
          email: string;
          full_name: string | null;
          password_hash: string | null;
          role: string;
          status: string;
          email_verified_at: string | null;
          failed_login_attempts: number;
          locked_until: string | null;
          google_sub: string | null;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenant_id,
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name,
      passwordHash: row.password_hash,
      role: row.role,
      status: row.status,
      emailVerifiedAt: row.email_verified_at,
      failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
      lockedUntil: row.locked_until,
      googleSub: row.google_sub,
    };
  }

  async linkGoogleAccount(membershipId: string, googleSub: string): Promise<void> {
    await this.pool.query(`SELECT auth_link_google_account($1, $2)`, [membershipId, googleSub]);
  }

  async updatePasswordHash(membershipId: string, passwordHash: string): Promise<void> {
    await this.pool.query(`SELECT auth_update_password_hash($1, $2)`, [membershipId, passwordHash]);
  }

  async createTenantWorkspace(input: {
    firmName: string;
    fullName: string;
    email: string;
    passwordHash: string;
  }): Promise<CreatedWorkspaceResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query<{ exists: boolean }>(
        'SELECT auth_email_exists($1) AS exists',
        [input.email.toLowerCase()],
      );
      if (existing.rows[0]?.exists) {
        await client.query('ROLLBACK');
        throw new EmailAlreadyExistsError();
      }

      const tenantId = randomUUID();
      const userId = randomUUID();
      const membershipId = randomUUID();
      const clientId = randomUUID();
      const slug = `${input.firmName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomBytes(3).toString('hex')}`;
      const alias = `ap-${slug}@ingest.ledgermatch.app`;
      const secretHash = randomBytes(32);

      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);

      await client.query(
        `INSERT INTO tenants (id, name, slug, default_currency) VALUES ($1, $2, $3, 'USD')`,
        [tenantId, input.firmName, slug],
      );

      await client.query(
        `INSERT INTO tenant_memberships (id, tenant_id, user_id, email, full_name, password_hash, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'owner', 'active')`,
        [membershipId, tenantId, userId, input.email.toLowerCase(), input.fullName, input.passwordHash],
      );

      await client.query(
        `INSERT INTO clients (id, tenant_id, legal_name, display_name, ingestion_alias, ingestion_secret_hash)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [clientId, tenantId, input.firmName, `${input.firmName} (Default)`, alias, secretHash],
      );

      await client.query('COMMIT');

      return {
        user: {
          id: userId,
          email: input.email.toLowerCase(),
          fullName: input.fullName,
          role: 'owner',
        },
        tenant: { id: tenantId, name: input.firmName, slug },
        defaultClient: { id: clientId, ingestionAlias: alias },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async createGoogleWorkspace(input: {
    firmName: string;
    fullName: string;
    email: string;
    googleSub: string;
  }): Promise<CreatedWorkspaceResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await client.query<{ exists: boolean }>(
        'SELECT auth_email_exists($1) AS exists',
        [input.email.toLowerCase()],
      );
      if (existing.rows[0]?.exists) {
        await client.query('ROLLBACK');
        throw new EmailAlreadyExistsError();
      }

      const tenantId = randomUUID();
      const userId = randomUUID();
      const membershipId = randomUUID();
      const clientId = randomUUID();
      const slugBase = input.firmName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
      const slug = `${slugBase}-${randomBytes(3).toString('hex')}`;
      const alias = `ap-${slug}@ingest.ledgermatch.app`;
      const secretHash = randomBytes(32);

      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);

      await client.query(
        `INSERT INTO tenants (id, name, slug, default_currency) VALUES ($1, $2, $3, 'USD')`,
        [tenantId, input.firmName, slug],
      );

      await client.query(
        `INSERT INTO tenant_memberships
           (id, tenant_id, user_id, email, full_name, password_hash, role, status, email_verified_at, auth_provider, google_sub)
         VALUES ($1, $2, $3, $4, $5, NULL, 'owner', 'active', now(), 'google', $6)`,
        [membershipId, tenantId, userId, input.email.toLowerCase(), input.fullName, input.googleSub],
      );

      await client.query(
        `INSERT INTO clients (id, tenant_id, legal_name, display_name, ingestion_alias, ingestion_secret_hash)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [clientId, tenantId, input.firmName, `${input.firmName} (Default)`, alias, secretHash],
      );

      await client.query('COMMIT');

      return {
        user: {
          id: userId,
          email: input.email.toLowerCase(),
          fullName: input.fullName,
          role: 'owner',
        },
        tenant: { id: tenantId, name: input.firmName, slug },
        defaultClient: { id: clientId, ingestionAlias: alias },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getWorkspaceContext(
    tenantId: string,
    membershipId: string,
  ): Promise<WorkspaceContextResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [membershipId]);

      const tenantRes = await client.query(
        `SELECT id, name, slug, plan_code FROM tenants WHERE id = $1`,
        [tenantId],
      );
      const clientsRes = await client.query(
        `SELECT id, display_name, ingestion_alias, default_currency FROM clients WHERE tenant_id = $1`,
        [tenantId],
      );

      await client.query('COMMIT');
      return {
        tenant: (tenantRes.rows[0] as WorkspaceContextResult['tenant']) ?? null,
        clients: clientsRes.rows as WorkspaceContextResult['clients'],
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
