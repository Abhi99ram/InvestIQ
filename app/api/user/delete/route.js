import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireUser, isAdminEmail, clearSessionCookie } from '../../../../lib/auth';
import { sendMail, HELPDESK_EMAIL } from '../../../../lib/mailer';
import { emailLayout, p, MAIL_HEADERS } from '../../../../lib/emailTemplates';

export const dynamic = 'force-dynamic';

// Delete an account. Users may delete only themselves; admins may delete anyone via targetEmail.
export async function DELETE(request) {
  const { user: me, error } = await requireUser(request);
  if (error) return error;

  try {
    const body = await request.json().catch(() => ({}));
    const admin = isAdminEmail(me.email);
    const targetEmail = (admin && body.targetEmail ? String(body.targetEmail) : me.email).toLowerCase();

    const target = await prisma.user.findUnique({ where: { email: targetEmail } });
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    await prisma.user.delete({ where: { id: target.id } });

    const text = `Hello ${target.name || 'User'},\n\nYour InvestIQ account has been deleted and its personal data removed from our active database.\n\nThank you for using InvestIQ.`;
    await Promise.all([
      sendMail({
        to: target.email,
        subject: 'InvestIQ Account Deletion Confirmation',
        text,
        html: emailLayout({
          title: 'Account deleted',
          bodyHtml: p(`Hello ${target.name || 'User'},`) + p('Your InvestIQ account has been deleted and its personal data removed from our active database.') + p('Thank you for using InvestIQ.'),
          footer: 'This is a transactional confirmation of account closure.',
        }),
        headers: MAIL_HEADERS,
      }),
      sendMail({
        fromName: 'InvestIQ System',
        to: HELPDESK_EMAIL,
        subject: `User Deleted Account: ${target.email}`,
        text: `Deleted account:\nName: ${target.name}\nEmail: ${target.email}\nJoined: ${target.createdAt}\nDeleted by: ${target.id === me.id ? 'the user' : `admin ${me.email}`}`,
      }),
    ]);

    const response = NextResponse.json({ success: true, message: 'User deleted successfully' });
    return target.id === me.id ? clearSessionCookie(response) : response;
  } catch (err) {
    console.error('[User Delete Error]', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
