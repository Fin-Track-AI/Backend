import nodemailer from 'nodemailer';

export class EmailService {
  static getTransporter() {
    const pass = process.env.SMTP_PASS ? process.env.SMTP_PASS.replace(/\s+/g, '') : undefined;

    // If explicit service like 'gmail' is set
    if (process.env.SMTP_SERVICE && process.env.SMTP_USER && pass) {
      return nodemailer.createTransport({
        service: process.env.SMTP_SERVICE,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        auth: {
          user: process.env.SMTP_USER,
          pass,
        },
      });
    }

    // Standard SMTP Host/Port
    if (
      process.env.SMTP_HOST &&
      process.env.SMTP_USER &&
      pass
    ) {
      return nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT || '587', 10),
        secure: process.env.SMTP_PORT === '465' || process.env.SMTP_SECURE === 'true',
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        socketTimeout: 15000,
        auth: {
          user: process.env.SMTP_USER,
          pass,
        },
      });
    }
    return null;
  }

  static async sendViaGoogleScript({ email, otp, html }) {
    const scriptUrl = process.env.GOOGLE_SCRIPT_EMAIL_URL.trim();
    const res = await fetch(scriptUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      redirect: 'follow',
      body: JSON.stringify({
        to: email,
        subject: `${otp} is your FinTrack verification code`,
        html,
        secret: process.env.GOOGLE_SCRIPT_SECRET || '',
      }),
      signal: AbortSignal.timeout(15000),
    });

    const text = await res.text().catch(() => '');
    if (!res.ok) {
      return { sent: false, error: `Google Script error (${res.status}): ${text || res.statusText}` };
    }

    try {
      const parsed = JSON.parse(text);
      if (parsed && parsed.ok === false) {
        return { sent: false, error: parsed.error || 'Google Script failed to send email' };
      }
    } catch {
      // Non-JSON 200 OK response is acceptable if the Apps Script returned plain text
    }

    return { sent: true };
  }

  static async sendViaBrevo({ email, otp, html }) {
    const senderEmail = process.env.BREVO_SENDER_EMAIL || process.env.SMTP_USER;
    if (!senderEmail) {
      return { sent: false, error: 'BREVO_SENDER_EMAIL or SMTP_USER must be set when using BREVO_API_KEY.' };
    }

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { name: 'FinTrack AI', email: senderEmail },
        to: [{ email }],
        subject: `${otp} is your FinTrack verification code`,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { sent: false, error: `Brevo API error (${res.status}): ${body || res.statusText}` };
    }
    return { sent: true };
  }

  static async sendViaResend({ email, otp, html }) {
    const from = process.env.RESEND_FROM || process.env.SMTP_FROM || 'FinTrack AI <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [email],
        subject: `${otp} is your FinTrack verification code`,
        html,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { sent: false, error: `Resend API error (${res.status}): ${body || res.statusText}` };
    }
    return { sent: true };
  }

  static async sendOtpEmail({ email, otp }) {
    console.log(`\n========================================`);
    console.log(`📧 [EMAIL OTP DISPATCH] -> To: ${email}`);
    console.log(`⏰ Valid for: 5 minutes`);
    console.log(`========================================\n`);

    const html = `
      <div style="font-family: Arial, sans-serif; max-width: 500px; margin: 0 auto; padding: 20px; border: 1px solid #e2e8f0; border-radius: 8px;">
        <h2 style="color: #0F172A;">FinTrack Security Verification</h2>
        <p>Use the following 6-digit one-time password (OTP) to securely access your FinTrack account:</p>
        <div style="background-color: #f1f5f9; padding: 15px; text-align: center; border-radius: 6px; margin: 20px 0;">
          <span style="font-size: 32px; font-weight: bold; letter-spacing: 6px; color: #4F46E5;">${otp}</span>
        </div>
        <p style="color: #64748b; font-size: 13px;">This code will expire in 5 minutes. If you did not request this, please ignore this email.</p>
      </div>
    `;

    // Prefer HTTPS Email APIs (Render free tier blocks outbound SMTP ports 25/465/587)
    try {
      if (process.env.GOOGLE_SCRIPT_EMAIL_URL) {
        return await this.sendViaGoogleScript({ email, otp, html });
      }
      if (process.env.BREVO_API_KEY) {
        return await this.sendViaBrevo({ email, otp, html });
      }
      if (process.env.RESEND_API_KEY) {
        return await this.sendViaResend({ email, otp, html });
      }
    } catch (err) {
      console.error('HTTPS Email API error:', err.message);
      return { sent: false, error: err.message };
    }

    const transporter = this.getTransporter();

    if (!transporter) {
      console.error('SMTP Error: Email credentials (BREVO_API_KEY / RESEND_API_KEY / SMTP_USER) not configured on this server.');
      return { sent: false, error: 'Email service is not configured on the server. Please set BREVO_API_KEY, RESEND_API_KEY, or SMTP credentials.' };
    }

    try {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || `"FinTrack AI" <${process.env.SMTP_USER}>`,
        to: email,
        subject: `${otp} is your FinTrack verification code`,
        html,
      });
      return { sent: true };
    } catch (err) {
      console.error('SMTP Delivery error:', err.message);
      return { sent: false, error: err.message };
    }
  }
}
