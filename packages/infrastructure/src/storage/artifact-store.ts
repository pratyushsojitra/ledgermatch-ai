import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

export interface ArtifactStore {
  putObject(key: string, body: Buffer, contentType: string): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
}

export class LocalArtifactStore implements ArtifactStore {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  private resolveSafe(key: string): string {
    if (!key || key.includes('\0')) {
      throw new Error('INVALID_ARTIFACT_KEY');
    }
    const clean = key.replace(/^\/+/, '');
    if (!clean) {
      throw new Error('INVALID_ARTIFACT_KEY');
    }
    const target = resolve(this.baseDir, clean);
    const baseWithSep = this.baseDir.endsWith(sep) ? this.baseDir : this.baseDir + sep;
    if (!target.startsWith(baseWithSep)) {
      throw new Error('INVALID_ARTIFACT_KEY');
    }
    return target;
  }

  async putObject(key: string, body: Buffer): Promise<void> {
    const target = this.resolveSafe(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
  }

  async getObject(key: string): Promise<Buffer> {
    return readFile(this.resolveSafe(key));
  }

  async deleteObject(key: string): Promise<void> {
    await unlink(this.resolveSafe(key)).catch(() => {});
  }
}

export class R2ArtifactStore implements ArtifactStore {
  private readonly endpoint: string;

  constructor(
    private readonly cfg: {
      endpoint: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
    },
  ) {
    this.endpoint = cfg.endpoint.replace(/\/+$/, '');
  }

  private signHeaders(method: string, key: string, payloadHash: string, contentType?: string): Record<string, string> {
    const url = new URL(`${this.endpoint}/${encodeURIComponent(this.cfg.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`);
    const iso = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = iso.slice(0, 8);
    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': iso,
      ...(contentType ? { 'content-type': contentType } : {}),
    };
    const sorted = Object.keys(headers).sort();
    const canonicalHeaders = sorted.map((k) => `${k}:${headers[k]!.trim()}\n`).join('');
    const signedHeaders = sorted.join(';');
    const canonicalReq = [method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/auto/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', iso, scope, createHash('sha256').update(canonicalReq).digest('hex')].join('\n');
    const kDate = createHmac('sha256', `AWS4${this.cfg.secretAccessKey}`).update(dateStamp).digest();
    const kRegion = createHmac('sha256', kDate).update('auto').digest();
    const kService = createHmac('sha256', kRegion).update('s3').digest();
    const kSign = createHmac('sha256', kService).update('aws4_request').digest();
    const sig = createHmac('sha256', kSign).update(stringToSign).digest('hex');
    headers['Authorization'] = `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`;
    return headers;
  }

  async putObject(key: string, body: Buffer, contentType: string): Promise<void> {
    const url = `${this.endpoint}/${encodeURIComponent(this.cfg.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
    const hash = createHash('sha256').update(body).digest('hex');
    const res = await fetch(url, { method: 'PUT', headers: this.signHeaders('PUT', key, hash, contentType), body: new Uint8Array(body) });
    if (!res.ok) throw new Error(`R2_PUT_FAILED_${res.status}`);
  }

  async getObject(key: string): Promise<Buffer> {
    const url = `${this.endpoint}/${encodeURIComponent(this.cfg.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
    const hash = createHash('sha256').update('').digest('hex');
    const res = await fetch(url, { method: 'GET', headers: this.signHeaders('GET', key, hash) });
    if (!res.ok) throw new Error(`R2_GET_FAILED_${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async deleteObject(key: string): Promise<void> {
    const url = `${this.endpoint}/${encodeURIComponent(this.cfg.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
    const hash = createHash('sha256').update('').digest('hex');
    const res = await fetch(url, { method: 'DELETE', headers: this.signHeaders('DELETE', key, hash) });
    if (!res.ok && res.status !== 404) throw new Error(`R2_DELETE_FAILED_${res.status}`);
  }
}

export function createArtifactStore(env: {
  ARTIFACT_STORE?: string | undefined;
  ARTIFACT_LOCAL_DIR: string;
  R2_ENDPOINT?: string | undefined;
  R2_BUCKET?: string | undefined;
  R2_ACCESS_KEY_ID?: string | undefined;
  R2_SECRET_ACCESS_KEY?: string | undefined;
}): ArtifactStore {
  if (env.ARTIFACT_STORE === 'r2') {
    if (!env.R2_ENDPOINT || !env.R2_BUCKET || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) {
      throw new Error('MISSING_R2_CONFIG');
    }
    return new R2ArtifactStore({
      endpoint: env.R2_ENDPOINT,
      bucket: env.R2_BUCKET,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    });
  }
  return new LocalArtifactStore(env.ARTIFACT_LOCAL_DIR);
}
