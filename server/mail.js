// Sends the sign-in email. Configure ONE of these in the Vercel project's environment variables:
//   SMTP_USER + SMTP_PASS  (e.g. a Gmail address and a Gmail "app password"; delivers to anyone)
//   RESEND_API_KEY + RESEND_FROM  (Resend, same as betnow; needs a verified domain to email people other than yourself)
// With neither set outside production, the link is printed to the console for local testing.
import nodemailer from 'nodemailer';

export const mailConfigured = () => !!((process.env.SMTP_USER && process.env.SMTP_PASS) || process.env.RESEND_API_KEY);

export async function sendLoginEmail({ to, link, code }) {
  const subject = `${code} is your AptPilot sign-in code`;
  const text = `Your AptPilot sign-in code is ${code}\n\nOr tap this link to sign in:\n${link}\n\nThe code and link work for 20 minutes. If you didn't ask for this, ignore this email.`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:420px">
    <p style="font-size:15px">Your AptPilot sign-in code:</p>
    <p style="font-size:32px;font-weight:800;letter-spacing:6px;margin:8px 0">${code}</p>
    <p><a href="${link}" style="display:inline-block;background:#111;color:#fff;padding:12px 18px;border-radius:999px;text-decoration:none;font-weight:700">Sign in to AptPilot</a></p>
    <p style="color:#777;font-size:13px">The code and link work for 20 minutes. If you didn't ask for this, ignore this email.</p></div>`;

  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com', port: Number(process.env.SMTP_PORT || 465), secure: true,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    await t.sendMail({ from: process.env.MAIL_FROM || `AptPilot <${process.env.SMTP_USER}>`, to, subject, text, html });
    return;
  }
  if (process.env.RESEND_API_KEY) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: process.env.RESEND_FROM || process.env.MAIL_FROM || 'AptPilot <onboarding@resend.dev>', to: [to], subject, text, html }),
    });
    if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return;
  }
  console.log(`[sign-in] ${to}: code ${code} link ${link}`);
}

// Tells the app owner about new 💬 feedback. Goes to FEEDBACK_EMAIL, else to the
// SMTP account itself. Quietly skipped when mail isn't set up.
export async function sendFeedbackAlert({ text, user, page, viewLink }) {
  const to = process.env.FEEDBACK_EMAIL || process.env.SMTP_USER;
  if (!to || !process.env.SMTP_USER || !process.env.SMTP_PASS) return false;
  const t = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com', port: Number(process.env.SMTP_PORT || 465), secure: true,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
  const esc = (v) => String(v || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const who = user || 'Someone';
  await t.sendMail({
    from: process.env.MAIL_FROM || `AptPilot <${process.env.SMTP_USER}>`, to,
    subject: `💬 AptPilot feedback from ${who}`.slice(0, 120),
    text: `${who} wrote${page ? ` (on ${page})` : ''}:\n\n${text}\n\nAll feedback: ${viewLink || '(set FEEDBACK_KEY to get a link)'}`,
    html: `<div style="font-family:system-ui,sans-serif;max-width:520px"><p style="color:#777;font-size:13px">${esc(who)} wrote${page ? ` on ${esc(page)}` : ''}:</p>
      <p style="font-size:16px;white-space:pre-wrap;background:#f4f4f6;padding:14px;border-radius:12px">${esc(text)}</p>
      ${viewLink ? `<p><a href="${esc(viewLink)}">See all feedback</a></p>` : ''}</div>`,
  });
  return true;
}
