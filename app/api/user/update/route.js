import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { requireUser, isAdminEmail, publicUser, setSessionCookie } from '../../../../lib/auth';
import { sendMail, HELPDESK_EMAIL } from '../../../../lib/mailer';
import { emailLayout, p, box, MAIL_HEADERS } from '../../../../lib/emailTemplates';

export const dynamic = 'force-dynamic';

// Update a profile. Users may update only themselves; admins may update anyone via targetEmail.
export async function PUT(request) {
  const { user: me, error } = await requireUser(request);
  if (error) return error;

  try {
    const body = await request.json();
    const admin = isAdminEmail(me.email);
    const targetEmail = (admin && body.targetEmail ? String(body.targetEmail) : me.email).toLowerCase();

    const target = await prisma.user.findUnique({ where: { email: targetEmail } });
    if (!target) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    const name = body.name !== undefined ? String(body.name).trim().slice(0, 80) : target.name;
    const newEmail = body.email ? String(body.email).trim().toLowerCase() : target.email;
    const newMobile = body.mobile !== undefined ? String(body.mobile).trim() : target.mobile;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      return NextResponse.json({ error: 'Invalid email address' }, { status: 400 });
    }
    if (newMobile && !/^[0-9]{10}$/.test(newMobile)) {
      return NextResponse.json({ error: 'Invalid mobile number' }, { status: 400 });
    }
    if (newEmail !== target.email && await prisma.user.findUnique({ where: { email: newEmail } })) {
      return NextResponse.json({ error: 'This email is already in use' }, { status: 400 });
    }
    if (newMobile && newMobile !== target.mobile && await prisma.user.findUnique({ where: { mobile: newMobile } })) {
      return NextResponse.json({ error: 'This mobile number is already in use' }, { status: 400 });
    }

    const updated = await prisma.user.update({
      where: { id: target.id },
      data: { name, email: newEmail, mobile: newMobile },
    });

    const changes = [];
    if (updated.name !== target.name) changes.push(`Name: ${target.name || '-'} → ${updated.name || '-'}`);
    if (updated.email !== target.email) changes.push(`Email: ${target.email} → ${updated.email}`);
    if (updated.mobile !== target.mobile) changes.push(`Mobile: ${target.mobile || '-'} → ${updated.mobile || '-'}`);

    if (changes.length) {
      const text = `Hello ${updated.name || 'User'},\n\nYour InvestIQ profile was updated.\n\n${changes.join('\n')}\n\nIf you did not make this change, contact ${HELPDESK_EMAIL} immediately.`;
      const html = emailLayout({
        title: 'Your profile was updated',
        bodyHtml: p(`Hello ${updated.name || 'User'},`) + p('This confirms that your InvestIQ profile details were updated.') + box(changes)
          + p(`If you did not make this change, contact ${HELPDESK_EMAIL} immediately.`),
        footer: 'This is a security notification about your InvestIQ profile.',
      });
      // Tell both the old and the new address when the email changes.
      const recipients = [...new Set([target.email, updated.email])];
      await Promise.all([
        ...recipients.map(to => sendMail({ to, subject: 'Security Notification: InvestIQ Profile Updated', text, html, headers: MAIL_HEADERS })),
        sendMail({ fromName: 'InvestIQ System', to: HELPDESK_EMAIL, subject: `User Profile Updated: ${target.email}`, text: `User ${updated.id} (${target.email}) changed:\n${changes.join('\n')}${admin && me.id !== target.id ? `\nChanged by admin ${me.email}` : ''}` }),
      ]);
    }

    const response = NextResponse.json({ success: true, message: 'User updated successfully', user: publicUser(updated) });
    // Re-issue the session if the logged-in user changed their own email.
    if (updated.id === me.id) setSessionCookie(response, updated);
    return response;
  } catch (err) {
    console.error('[User Update Error]', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
