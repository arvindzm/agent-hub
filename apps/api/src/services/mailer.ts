import nodemailer from 'nodemailer';
import type { ApiConfig } from '../config.js';
import { logger } from '../logger.js';

export interface Mailer {
  sendVerificationEmail(to: string, verificationUrl: string): Promise<void>;
  isConfigured(): boolean;
  getStatusSummary(): { configured: boolean; host: string; port: number };
}

export function createMailer(config: ApiConfig): Mailer {
  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    auth:
      config.SMTP_USER && config.SMTP_PASS
        ? { user: config.SMTP_USER, pass: config.SMTP_PASS }
        : undefined,
  });

  return {
    isConfigured() {
      return Boolean(config.SMTP_HOST && config.SMTP_PORT);
    },
    getStatusSummary() {
      return {
        configured: Boolean(config.SMTP_HOST && config.SMTP_PORT),
        host: config.SMTP_HOST,
        port: config.SMTP_PORT,
      };
    },
    async sendVerificationEmail(to: string, verificationUrl: string) {
      try {
        await transporter.sendMail({
          from: config.SMTP_FROM,
          to,
          subject: 'Verify your Agent Hub owner account',
          text: `Verify your Agent Hub owner account by opening: ${verificationUrl}`,
          html: `<p>Verify your Agent Hub owner account:</p><p><a href="${verificationUrl}">Verify Email</a></p>`,
        });
      } catch (err) {
        logger.warn('SMTP delivery failed (expected if MailHog/SMTP is offline in local test)', {
          error: err instanceof Error ? err.message : 'unknown',
        });
      }
    },
  };
}
