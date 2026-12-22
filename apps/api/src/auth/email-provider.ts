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
