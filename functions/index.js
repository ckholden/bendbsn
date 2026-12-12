'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onValueCreated } = require('firebase-functions/v2/database');
const { logger } = require('firebase-functions');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');

admin.initializeApp();

// Welcome emails go out through Resend (https://resend.com) from the verified bendbsn.com domain.
// Set the key with: firebase functions:secrets:set RESEND_API_KEY
const RESEND_API_KEY = defineSecret('RESEND_API_KEY');
const WELCOME_FROM = 'BendBSN <hello@bendbsn.com>';
const WELCOME_REPLY_TO = 'hello@bendbsn.com';
// New-registration notices for the site owner. hello@ forwards to the owner's inbox.
const ADMIN_NOTIFY_TO = 'hello@bendbsn.com';
// Resend's free plan allows 100 emails a day and 2 API requests a second. One run sends at most
// WELCOME_DAILY_CAP, leaving room for test sends; anyone left over stays pending for the next run.
const WELCOME_DAILY_CAP = 90;
const WELCOME_SEND_GAP_MS = 700;
// sendWelcomeEmailOnSignup waits this long after a profile is created, then re-reads it, so a
// profile written in two steps is complete before it is read.
const WELCOME_SIGNUP_WAIT_MS = 20000;
// Abuse guard (found 2026-12-02): userProfiles/{uid}/email is written by the user, so it must never
// pick the recipient. Automatic welcome mail goes only to the account's Firebase Auth sign-in
// address, only for an account created in the last WELCOME_MAX_ACCOUNT_AGE_MS, and at most once per
// account: welcomeEmailLog/{uid} has no client read or write rule, so only this code can set it.
const WELCOME_MAX_ACCOUNT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const WELCOME_LOG = 'welcomeEmailLog';

// Profile text (display name, role) is user-written: one line, no control characters, capped.
function cleanText(s, max) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max || 80);
}

function welcomeEmailText(name, email) {
    return (
        `Hi ${name},\n\n` +
        `Your BendBSN account has been successfully created!\n\n` +
        `Please use your email address (${email}) and the password ` +
        `you created to log in.\n\n` +
        `Click the link below to access your account.\n\n` +
        `https://bendbsn.com\n`
    );
}

// For an admin-added placeholder (manual_ key): the person has no account yet.
function inviteEmailText(name, email) {
    return (
        `Hi ${name},\n\n` +
        `Your BendBSN account is ready.\n\n` +
        `To get started:\n` +
        `1. Go to https://bendbsn.com\n` +
        `2. Click "Register" and sign up using this email address (${email})\n` +
        `3. Create your password to activate your account\n\n` +
        `Once registered, you can log in anytime at https://bendbsn.com.\n`
    );
}

// Sends one email through Resend. The idempotency key stops a retried request from sending twice
// (Resend keeps it for 24 hours). Returns { ok, status, id, body } and never throws for an HTTP error.
async function sendResendEmail(apiKey, { to, subject, text, replyTo, idempotencyKey }) {
    const headers = {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers,
        body: JSON.stringify({
            from: WELCOME_FROM,
            to: [to],
            reply_to: replyTo || WELCOME_REPLY_TO,
            subject,
            text
        })
    });
    const body = await response.text();
    let id = null;
    try { id = JSON.parse(body).id || null; } catch (e) { /* non-JSON error body */ }
    return { ok: response.ok, status: response.status, id, body };
}

function sendWelcomeEmail(apiKey, { name, email, idempotencyKey }) {
    return sendResendEmail(apiKey, {
        to: email,
        subject: 'Welcome to BendBSN',
        text: welcomeEmailText(name, email),
        idempotencyKey
    });
}

// Decides whether the automatic welcome may go to this uid, and where. Returns { email, name } or
// { skip: reason }. The address is always the Firebase Auth one, never the profile's.
async function autoWelcomeRecipient(uid, profile) {
    if (uid.startsWith('manual_')) return { skip: 'placeholder' };
    if (!profile) return { skip: 'no profile' };
    if (profile.welcomeEmailSent || profile.welcomeEmailSkipped === true) return { skip: 'already sent or skipped' };
    const logged = await admin.database().ref(WELCOME_LOG + '/' + uid + '/sentAt').once('value');
    if (logged.val()) return { skip: 'already sent' };
    let user;
    try {
        user = await admin.auth().getUser(uid);
    } catch (e) {
        if (e && e.code === 'auth/user-not-found') return { skip: 'no sign-in account' };
        throw e;
    }
    if (!user.email) return { skip: 'sign-in account has no email' };
    if (user.disabled) return { skip: 'sign-in account disabled' };
    const created = Date.parse(user.metadata && user.metadata.creationTime);
    if (!(Date.now() - created <= WELCOME_MAX_ACCOUNT_AGE_MS)) return { skip: 'account older than 7 days' };
    const name = cleanText(profile.displayName || user.displayName, 60) || user.email.split('@')[0];
    return { email: user.email, name };
}

// Records a sent welcome in both places: the server-only log (the real once-only guard) and the
// profile flag the admin panel reads.
async function markWelcomeSent(uid, resendId) {
    await admin.database().ref(WELCOME_LOG + '/' + uid).update({ sentAt: Date.now(), resendId: resendId || null });
    await admin.database().ref('userProfiles/' + uid).update({ welcomeEmailSent: true });
}

// userProfiles/{uid}/isAdmin in the RTDB is the source of truth for admin rights: database.rules.json
// and the admin panel both check it. The isAdmin custom claim is only a mirror of that flag, so every
// admin check here reads the RTDB, and grant/revoke always writes both.
async function isRtdbAdmin(uid) {
    if (!uid) return false;
    const snap = await admin.database().ref('userProfiles/' + uid + '/isAdmin').once('value');
    return snap.val() === true;
}

/**
 * sendDailyWelcomeEmails
 *
 * Runs daily at 07:00 Pacific. Catch-up for sendWelcomeEmailOnSignup: picks up
 * anyone whose sign-up send failed. Candidates are profiles with welcomeEmailSent
 * not set (no manual_ placeholders, no welcomeEmailSkipped); each one then has to
 * pass autoWelcomeRecipient (own Auth address, account under 7 days old, never
 * sent before). At most WELCOME_DAILY_CAP sends per run; a 429 (rate or daily
 * quota) ends the run and the rest wait for tomorrow.
 */
exports.sendDailyWelcomeEmails = onSchedule(
    {
        schedule: '0 7 * * *',
        timeZone: 'America/Los_Angeles',
        secrets: [RESEND_API_KEY],
        timeoutSeconds: 300
    },
    async () => {
        const snap = await admin.database().ref('userProfiles').once('value');
        if (!snap.exists()) {
            logger.info('sendDailyWelcomeEmails: no userProfiles found — nothing to do');
            return;
        }

        const candidates = Object.entries(snap.val()).filter(
            ([uid, p]) => p && !p.welcomeEmailSent && !uid.startsWith('manual_') && p.welcomeEmailSkipped !== true
        );
        const pending = [];
        for (const [uid, p] of candidates) {
            const r = await autoWelcomeRecipient(uid, p);
            if (r.skip) logger.info(`sendDailyWelcomeEmails: skipping uid=${uid}: ${r.skip}`);
            else pending.push([uid, r]);
        }

        if (pending.length === 0) {
            logger.info('sendDailyWelcomeEmails: no pending welcome emails — nothing to do');
            return;
        }

        logger.info(`sendDailyWelcomeEmails: found ${pending.length} pending user(s)`);

        const batch = pending.slice(0, WELCOME_DAILY_CAP);
        if (pending.length > batch.length) {
            logger.info(
                `sendDailyWelcomeEmails: sending ${batch.length} today (daily cap);` +
                ` ${pending.length - batch.length} left for the next run`
            );
        }

        const apiKey = RESEND_API_KEY.value();
        let sent = 0;
        let failed = 0;

        for (let i = 0; i < batch.length; i++) {
            const [uid, r] = batch[i];
            try {
                const result = await sendWelcomeEmail(apiKey, {
                    name: r.name,
                    email: r.email,
                    idempotencyKey: `welcome-${uid}`
                });
                if (result.ok) {
                    await markWelcomeSent(uid, result.id);
                    sent++;
                    logger.info(`sendDailyWelcomeEmails: sent to ${r.email} (resend id ${result.id})`);
                } else {
                    logger.error(
                        `sendDailyWelcomeEmails: Resend returned ${result.status} for` +
                        ` ${r.email}: ${result.body}`
                    );
                    failed++;
                    if (result.status === 429) {
                        logger.warn('sendDailyWelcomeEmails: Resend rate or daily limit reached; stopping this run');
                        break;
                    }
                }
            } catch (err) {
                logger.error(`sendDailyWelcomeEmails: exception for ${r.email}:`, err);
                failed++;
            }

            // Stay under Resend's 2 requests a second
            if (i < batch.length - 1) {
                await new Promise(res => setTimeout(res, WELCOME_SEND_GAP_MS));
            }
        }

        logger.info(
            `sendDailyWelcomeEmails: complete — sent=${sent}, failed=${failed}`
        );
    }
);

// Tells the site owner about a new sign-up (this replaced the sign-up page's EmailJS/FormSubmit
// notice). Once per account, logged in welcomeEmailLog/{uid}/adminNotifiedAt and in notificationLog
// for the admin panel. Never throws.
async function notifyAdminOfRegistration(apiKey, uid, profile, authEmail) {
    try {
        const logRef = admin.database().ref(WELCOME_LOG + '/' + uid + '/adminNotifiedAt');
        if ((await logRef.once('value')).val()) return;
        const name = cleanText(profile.displayName, 60) || authEmail.split('@')[0];
        const role = cleanText(profile.role_label || profile.role, 40) || 'N/A';
        const result = await sendResendEmail(apiKey, {
            to: ADMIN_NOTIFY_TO,
            subject: 'BendBSN: New Registration - ' + name,
            text: `NEW USER REGISTERED\n\nName: ${name}\nEmail: ${authEmail}\nRole: ${role}\n\n` +
                'This user has been auto-approved and can now log in.\n\n' +
                'Review users anytime: https://bendbsn.com/admin/\n',
            idempotencyKey: `regnotice-${uid}`
        });
        const now = Date.now();
        if (result.ok) await logRef.set(now);
        await admin.database().ref('notificationLog').push({
            name, email: authEmail, username: authEmail, type: 'new_registration', role,
            timestamp: now, date: new Date(now).toISOString(),
            status: result.ok ? 'sent_resend' : 'failed',
            method: 'Resend',
            ...(result.ok ? {} : { error: `Resend returned ${result.status}` })
        });
        if (!result.ok) logger.error(`notifyAdminOfRegistration: Resend returned ${result.status} for uid=${uid}`);
    } catch (err) {
        logger.error(`notifyAdminOfRegistration: exception for uid=${uid}:`, err);
    }
}

/**
 * sendWelcomeEmailOnSignup
 *
 * Runs when a new userProfiles/{uid} node is created. After WELCOME_SIGNUP_WAIT_MS
 * it re-reads the profile, tells the owner about the new account, and sends the
 * welcome email if autoWelcomeRecipient allows it (own Auth address, new account,
 * never sent). Same idempotency key as the daily job (welcome-<uid>). On failure it
 * leaves welcomeEmailSent false and the 07:00 run retries.
 */
exports.sendWelcomeEmailOnSignup = onValueCreated(
    {
        ref: '/userProfiles/{uid}',
        instance: 'bendbsn-17377-default-rtdb',
        secrets: [RESEND_API_KEY],
        timeoutSeconds: 60
    },
    async (event) => {
        const uid = event.params.uid;
        if (uid.startsWith('manual_')) return;

        await new Promise(r => setTimeout(r, WELCOME_SIGNUP_WAIT_MS));

        const p = (await admin.database().ref('userProfiles/' + uid).once('value')).val();
        const r = await autoWelcomeRecipient(uid, p);
        const apiKey = RESEND_API_KEY.value();

        // The owner notice: once per new account, to the fixed owner address, whatever the welcome does.
        if (p) {
            let u = null;
            try { u = await admin.auth().getUser(uid); } catch (e) { /* no sign-in account: no notice */ }
            const fresh = u && Date.now() - Date.parse(u.metadata && u.metadata.creationTime) <= WELCOME_MAX_ACCOUNT_AGE_MS;
            if (u && u.email && !u.disabled && fresh) await notifyAdminOfRegistration(apiKey, uid, p, u.email);
        }

        if (r.skip) {
            logger.info(`sendWelcomeEmailOnSignup: nothing to send for uid=${uid}: ${r.skip}`);
            return;
        }

        try {
            const result = await sendWelcomeEmail(apiKey, {
                name: r.name,
                email: r.email,
                idempotencyKey: `welcome-${uid}`
            });
            if (result.ok) {
                await markWelcomeSent(uid, result.id);
                logger.info(`sendWelcomeEmailOnSignup: sent to ${r.email} (resend id ${result.id})`);
            } else {
                logger.error(
                    `sendWelcomeEmailOnSignup: Resend returned ${result.status} for ${r.email}: ${result.body};` +
                    ' the daily run will retry'
                );
            }
        } catch (err) {
            logger.error(`sendWelcomeEmailOnSignup: exception for ${r.email}; the daily run will retry:`, err);
        }
    }
);

// Feedback tickets: at most this many owner emails a day, so a flood of tickets cannot use up the
// Resend daily quota that welcome emails need. Tickets past the cap are still saved and shown in admin.
const TICKET_NOTICE_DAILY_CAP = 20;

/**
 * onTicketCreated
 *
 * Emails the owner (fixed ADMIN_NOTIFY_TO) when a feedback ticket is filed from the
 * shared header's Feedback dialog, and sets emailNotified on the ticket. Replaced the
 * browser's EmailJS send. Never emails the ticket's author or any address in the ticket.
 */
exports.onTicketCreated = onValueCreated(
    {
        ref: '/appTickets/{ticketId}',
        instance: 'bendbsn-17377-default-rtdb',
        secrets: [RESEND_API_KEY],
        timeoutSeconds: 30
    },
    async (event) => {
        const ticketId = event.params.ticketId;
        const t = event.data && typeof event.data.val === 'function' ? event.data.val() : null;
        if (!t || typeof t !== 'object') return;

        const day = new Date().toISOString().slice(0, 10);
        const counter = await admin.database().ref('ticketNoticeCount/' + day).transaction(n => {
            n = n || 0;
            return n >= TICKET_NOTICE_DAILY_CAP ? undefined : n + 1;
        });
        if (!counter.committed) {
            logger.warn(`onTicketCreated: daily cap of ${TICKET_NOTICE_DAILY_CAP} reached; no email for ${ticketId}`);
            return;
        }

        const category = cleanText(t.category, 40) || 'Feedback';
        const priority = cleanText(t.priority, 20) || 'n/a';
        const name = cleanText(t.name, 60) || 'A user';
        const message = String(t.message == null ? '' : t.message).slice(0, 4000);
        try {
            const result = await sendResendEmail(RESEND_API_KEY.value(), {
                to: ADMIN_NOTIFY_TO,
                subject: `[BendBSN Ticket] ${category} - ${priority} priority`,
                text: `${name} submitted a ${category}:\n\n${message}\n\nPriority: ${priority}\n\n` +
                    'Review tickets: https://bendbsn.com/admin/\n',
                idempotencyKey: `ticket-${ticketId}`
            });
            if (result.ok) {
                await admin.database().ref('appTickets/' + ticketId).update({ emailNotified: true });
                logger.info(`onTicketCreated: owner emailed for ${ticketId} (resend id ${result.id})`);
            } else {
                logger.error(`onTicketCreated: Resend returned ${result.status} for ${ticketId}: ${result.body}`);
            }
        } catch (err) {
            logger.error(`onTicketCreated: exception for ${ticketId}:`, err);
        }
    }
);

/**
 * sendTestWelcomeEmail
 *
 * Admin-only callable that sends the welcome email to the CALLER's own sign-in
 * address, never anyone else's, through the same path as sendDailyWelcomeEmails.
 * It does not touch welcomeEmailSent. Used to check delivery and SPF/DKIM/DMARC.
 *
 * Usage from the admin panel console:
 *   await firebase.functions().httpsCallable('sendTestWelcomeEmail')();
 */
exports.sendTestWelcomeEmail = onCall(
    { region: 'us-central1', secrets: [RESEND_API_KEY] },
    async (request) => {
        const auth = request.auth;
        if (!auth) throw new HttpsError('unauthenticated', 'Authentication required.');
        if (!(await isRtdbAdmin(auth.uid))) {
            throw new HttpsError('permission-denied', 'Admins only.');
        }
        const email = auth.token.email;
        if (!email) throw new HttpsError('failed-precondition', 'Your account has no email address.');

        const name = auth.token.name || email.split('@')[0];
        const result = await sendWelcomeEmail(RESEND_API_KEY.value(), { name, email });
        if (!result.ok) {
            logger.error(`sendTestWelcomeEmail: Resend returned ${result.status} for ${email}: ${result.body}`);
            throw new HttpsError('internal', `Resend returned ${result.status}.`);
        }
        logger.info(`sendTestWelcomeEmail: sent to ${email} (resend id ${result.id}) by caller=${auth.uid}`);
        return { id: result.id, to: email };
    }
);

/**
 * sendVerificationEmail
 *
 * Called by the sign-in page's "Check your email" step (Dec 2026). Emails the caller's own
 * Firebase Auth address a link that confirms it, from hello@bendbsn.com through Resend, in
 * place of Firebase's default noreply@<project>.firebaseapp.com email. Never takes an address
 * or a continue URL from the client. Limited per account (server-only verifyEmailLog/{uid}):
 * one send per VERIFY_SEND_GAP_MS, VERIFY_DAILY_CAP a day.
 *
 * Usage: POST https://us-central1-bendbsn-17377.cloudfunctions.net/sendVerificationEmail
 *        with the caller's ID token (callable protocol, body {"data":{}}).
 */
const VERIFY_SEND_GAP_MS = 60 * 1000;
const VERIFY_DAILY_CAP = 5;
const VERIFY_CONTINUE_URL = 'https://bendbsn.com/';

function verificationEmailText(name, link) {
    return (
        `Hi ${name},\n\n` +
        `Thanks for signing up for BendBSN. Please confirm your email address by opening this link:\n\n` +
        `${link}\n\n` +
        `Then go back to BendBSN and press "I've confirmed it".\n\n` +
        `If you didn't create a BendBSN account, you can ignore this email.\n`
    );
}

exports.sendVerificationEmail = onCall(
    { region: 'us-central1', secrets: [RESEND_API_KEY], timeoutSeconds: 30 },
    async (request) => {
        const auth = request.auth;
        if (!auth) throw new HttpsError('unauthenticated', 'Authentication required.');
        let user;
        try {
            user = await admin.auth().getUser(auth.uid);
        } catch (e) {
            throw new HttpsError('not-found', 'No sign-in record for this account.');
        }
        if (!user.email) throw new HttpsError('failed-precondition', 'This account has no email address.');
        if (user.emailVerified) return { alreadyVerified: true };

        // Per-account limit, claimed in a transaction so two quick presses cannot both send.
        const now = Date.now();
        const day = new Date(now).toISOString().slice(0, 10);
        const logRef = admin.database().ref(`verifyEmailLog/${auth.uid}`);
        const tx = await logRef.transaction((cur) => {
            const c = cur || {};
            const count = c.day === day ? (c.count || 0) : 0;
            if (c.lastAt && now - c.lastAt < VERIFY_SEND_GAP_MS) return; // abort: too soon
            if (count >= VERIFY_DAILY_CAP) return;                       // abort: daily cap
            return { day, count: count + 1, lastAt: now };
        });
        if (!tx.committed) throw new HttpsError('resource-exhausted', 'Too many emails in a short time.');

        let link;
        try {
            link = await admin.auth().generateEmailVerificationLink(user.email, { url: VERIFY_CONTINUE_URL });
        } catch (e) {
            logger.error(`sendVerificationEmail: link failed for uid=${auth.uid}: ${e && e.code} ${e && e.message}`);
            if (e && /too-many|exceed/i.test(String(e.code) + String(e.message))) {
                throw new HttpsError('resource-exhausted', 'Too many emails in a short time.');
            }
            throw new HttpsError('internal', 'Could not create the link.');
        }

        const name = cleanText(user.displayName, 60) || user.email.split('@')[0];
        const result = await sendResendEmail(RESEND_API_KEY.value(), {
            to: user.email,
            subject: 'Confirm your BendBSN email',
            text: verificationEmailText(name, link),
            idempotencyKey: `verify-${auth.uid}-${now}`
        });
        if (!result.ok) {
            logger.error(`sendVerificationEmail: Resend returned ${result.status} for uid=${auth.uid}: ${result.body}`);
            throw new HttpsError('internal', `Resend returned ${result.status}.`);
        }
        logger.info(`sendVerificationEmail: sent to uid=${auth.uid} (resend id ${result.id})`);
        return { sent: true };
    }
);

/**
 * adminSendWelcomeEmail
 *
 * Admin-only callable behind the admin panel's welcome-email buttons (replaced EmailJS
 * in the browser). data: { uid }.
 * - A registered account gets the welcome email at its Firebase Auth address (never
 *   the profile's email field), and is marked sent in welcomeEmailLog and the profile.
 * - An admin-added placeholder (manual_ key, no account yet) gets the invite text at
 *   the address the admin typed, and its profile is marked sent.
 *
 * Usage: await firebase.functions().httpsCallable('adminSendWelcomeEmail')({ uid });
 */
exports.adminSendWelcomeEmail = onCall(
    { region: 'us-central1', secrets: [RESEND_API_KEY] },
    async (request) => {
        const auth = request.auth;
        if (!auth) throw new HttpsError('unauthenticated', 'Authentication required.');
        if (!(await isRtdbAdmin(auth.uid))) throw new HttpsError('permission-denied', 'Admins only.');

        const uid = request.data && request.data.uid;
        if (typeof uid !== 'string' || !uid || uid.length > 128 || /[.#$\[\]\/]/.test(uid)) {
            throw new HttpsError('invalid-argument', 'uid is required.');
        }
        const profileRef = admin.database().ref('userProfiles/' + uid);
        const p = (await profileRef.once('value')).val();
        if (!p) throw new HttpsError('not-found', 'No such user.');

        let to, subject, text, idempotencyKey;
        if (uid.startsWith('manual_')) {
            to = String(p.email || '').trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.length > 254) {
                throw new HttpsError('failed-precondition', 'That user has no valid email address.');
            }
            const name = cleanText(p.displayName, 60) || to.split('@')[0];
            subject = 'Your BendBSN account is ready';
            text = inviteEmailText(name, to);
            idempotencyKey = `invite-${uid}`;
        } else {
            let user;
            try {
                user = await admin.auth().getUser(uid);
            } catch (e) {
                if (e && e.code === 'auth/user-not-found') throw new HttpsError('not-found', 'That account has no sign-in record.');
                throw new HttpsError('internal', 'Could not look up user.');
            }
            if (!user.email) throw new HttpsError('failed-precondition', 'That account has no email address.');
            to = user.email;
            const name = cleanText(p.displayName || user.displayName, 60) || to.split('@')[0];
            subject = 'Welcome to BendBSN';
            text = welcomeEmailText(name, to);
            idempotencyKey = `welcome-${uid}`;
        }

        const result = await sendResendEmail(RESEND_API_KEY.value(), { to, subject, text, idempotencyKey });
        if (!result.ok) {
            logger.error(`adminSendWelcomeEmail: Resend returned ${result.status} for uid=${uid}: ${result.body}`);
            throw new HttpsError('internal', `Resend returned ${result.status}.`);
        }
        if (uid.startsWith('manual_')) await profileRef.update({ welcomeEmailSent: true });
        else await markWelcomeSent(uid, result.id);
        logger.info(`adminSendWelcomeEmail: sent to ${to} for uid=${uid} (resend id ${result.id}) by caller=${auth.uid}`);
        return { id: result.id, to };
    }
);

/**
 * setAdminClaim
 *
 * Callable function that grants or revokes admin rights: it writes both the RTDB
 * userProfiles/{uid}/isAdmin flag (what the rules check) and the isAdmin custom claim.
 * Caller must have isAdmin: true in their userProfiles RTDB node.
 *
 * Usage from admin panel:
 *   const fn = firebase.functions().httpsCallable('setAdminClaim');
 *   await fn({ uid: targetUid, revoke: false });
 */
exports.setAdminClaim = onCall({ region: 'us-central1' }, async (request) => {
    const auth = request.auth;
    if (!auth) {
        throw new HttpsError('unauthenticated', 'Authentication required.');
    }

    // The RTDB flag is authoritative. A stale custom claim alone (e.g. left over after a revoke)
    // must not be enough to grant or revoke admin rights.
    if (!(await isRtdbAdmin(auth.uid))) {
        throw new HttpsError('permission-denied', 'Admins only.');
    }

    const { uid, revoke } = request.data || {};
    if (typeof uid !== 'string' || !uid) throw new HttpsError('invalid-argument', 'uid is required.');
    if (uid.startsWith('manual_')) {
        throw new HttpsError('failed-precondition', 'That account has not registered yet.');
    }
    if (revoke && uid === auth.uid) {
        throw new HttpsError('failed-precondition', 'You cannot remove your own admin rights.');
    }
    try {
        await admin.auth().getUser(uid);
    } catch (e) {
        if (e.code === 'auth/user-not-found') throw new HttpsError('not-found', 'That account has not registered yet.');
        throw new HttpsError('internal', 'Could not look up user.');
    }
    if (revoke) {
        const admins = await admin.database().ref('userProfiles').orderByChild('isAdmin').equalTo(true).once('value');
        if (admins.numChildren() <= 1 && admins.hasChild(uid)) {
            throw new HttpsError('failed-precondition', 'Cannot remove the last remaining admin.');
        }
    }

    // Write both, so the rules (RTDB flag) and the claim can never disagree. Previously a revoke only
    // cleared the claim; the RTDB flag stayed true and bootstrapAdminClaims re-granted the claim nightly.
    await admin.auth().setCustomUserClaims(uid, revoke ? {} : { isAdmin: true });
    if (revoke) {
        await admin.database().ref('userProfiles/' + uid + '/isAdmin').remove();
    } else {
        await admin.database().ref('userProfiles/' + uid + '/isAdmin').set(true);
    }
    logger.info(`setAdminClaim: ${revoke ? 'revoked' : 'granted'} isAdmin for uid=${uid} by caller=${auth.uid}`);
    return { success: true };
});

/**
 * bootstrapAdminClaims
 *
 * Scheduled function that runs daily and keeps custom claims in sync with the RTDB:
 * every userProfile with isAdmin: true gets the claim, and any user holding the claim
 * whose RTDB flag is gone has it cleared.
 * Idempotent — safe to run repeatedly.
 */
exports.bootstrapAdminClaims = onSchedule(
    { schedule: 'every 24 hours', region: 'us-central1' },
    async () => {
        const snap = await admin.database().ref('userProfiles')
            .orderByChild('isAdmin').equalTo(true).once('value');
        const rtdbAdmins = new Set();
        snap.forEach(child => { rtdbAdmins.add(child.key); });

        // Clear stale claims: anyone holding isAdmin in their token whose RTDB flag is gone.
        let cleared = 0;
        let pageToken;
        do {
            const page = await admin.auth().listUsers(1000, pageToken);
            for (const u of page.users) {
                if (u.customClaims?.isAdmin === true && !rtdbAdmins.has(u.uid)) {
                    try {
                        await admin.auth().setCustomUserClaims(u.uid, {});
                        cleared++;
                        logger.info(`bootstrapAdminClaims: cleared stale claim for uid=${u.uid}`);
                    } catch (err) {
                        logger.error(`bootstrapAdminClaims: failed to clear claim for uid=${u.uid}`, err);
                    }
                }
            }
            pageToken = page.pageToken;
        } while (pageToken);
        if (cleared) logger.info(`bootstrapAdminClaims: cleared ${cleared} stale claim(s)`);

        if (!snap.exists()) {
            logger.info('bootstrapAdminClaims: no admin profiles found');
            return;
        }

        const promises = [];
        snap.forEach(child => {
            promises.push(
                admin.auth().setCustomUserClaims(child.key, { isAdmin: true })
                    .then(() => logger.info(`bootstrapAdminClaims: set claim for uid=${child.key}`))
                    .catch(err => logger.error(`bootstrapAdminClaims: failed for uid=${child.key}`, err))
            );
        });
        await Promise.all(promises);
        logger.info(`bootstrapAdminClaims: processed ${promises.length} admin user(s)`);
    }
);

/**
 * backfillTenantId
 *
 * One-time callable that writes tenantId: 'bendbsn' to every userProfile
 * that is missing it. Call once from the admin panel after deploy.
 */
exports.backfillTenantId = onCall({ region: 'us-central1' }, async (request) => {
    const auth = request.auth;
    if (!auth) throw new HttpsError('unauthenticated', 'Authentication required.');
    if (!(await isRtdbAdmin(auth.uid))) {
        throw new HttpsError('permission-denied', 'Admins only.');
    }

    const snap = await admin.database().ref('userProfiles').once('value');
    const updates = {};
    snap.forEach(child => {
        if (!child.val()?.tenantId) {
            updates[child.key + '/tenantId'] = 'bendbsn';
        }
    });

    if (Object.keys(updates).length > 0) {
        await admin.database().ref('userProfiles').update(updates);
    }
    logger.info(`backfillTenantId: updated ${Object.keys(updates).length} profile(s)`);
    return { updated: Object.keys(updates).length };
});
