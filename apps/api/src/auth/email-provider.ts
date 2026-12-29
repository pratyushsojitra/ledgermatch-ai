export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  token?: string;
}

export interface EmailProvider {
  send(msg: EmailMessage): Promise<void>;
}

export const consoleEmailProvider: EmailProvider = {
  async send(msg: EmailMessage) {
    console.log(
      JSON.stringify({
        msg: 'email_provider_console',
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
      }),
    );
  },
};

export function createResendEmailProvider(opts: { apiKey: string; from: string }): EmailProvider {
  return {
    async send(msg: EmailMessage) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: opts.from,
          to: [msg.to],
          subject: msg.subject,
          text: msg.text,
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Resend email delivery failed (${res.status}): ${body.slice(0, 200)}`);
      }
    },
  };
}

export function createEmailProviderFromEnv(env: NodeJS.ProcessEnv = process.env): EmailProvider {
  const provider = env.EMAIL_PROVIDER ?? 'console';
  if (provider === 'resend') {
    const apiKey = env.EMAIL_API_KEY ?? '';
    const from = env.EMAIL_FROM ?? 'alerts@ledgermatch.app';
    if (!apiKey) {
      throw new Error('EMAIL_API_KEY is required when EMAIL_PROVIDER=resend');
    }
    return createResendEmailProvider({ apiKey, from });
  }
  return consoleEmailProvider;
}
