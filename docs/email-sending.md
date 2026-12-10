# Bulk email from templates

Rev Hub can send one template to many contacts at once from a Gmail or Google Workspace address. Every email sent, and every reply, shows on the contact's timeline under **Emails**.

## What you need

- Up to two sending addresses (any Gmail or Workspace mailbox).
- 2-Step Verification turned on for each address.
- An **app password** for each address.

No new Vercel settings are needed. Rev Hub uses what is already set on the **api** project:

| Setting | Used for |
| --- | --- |
| `INTEGRATIONS_ENCRYPTION_KEY` | Locks the app passwords before they are stored |
| `BETTER_AUTH_SECRET` | Signs unsubscribe links (or set `EMAIL_LINK_SECRET` to use a separate key) |
| `APP_URL` | The web address put in unsubscribe links. It must be the **web** address, like `https://web-rho-one-73.vercel.app` |

## 1. Make an app password (for each address)

1. Sign in to the mailbox and open <https://myaccount.google.com/security>.
2. Turn on **2-Step Verification** if it is off.
3. Open <https://myaccount.google.com/apppasswords>, type the name `Rev Hub`, and press **Create**.
4. Copy the 16-letter password Google shows. You will not see it again.

If the app passwords page says it is not available, a Workspace admin has switched it off. They can turn it back on under **Admin console, Security, Less secure apps / App passwords**, or allow 2-Step Verification for the user.

IMAP must be on so Rev Hub can read replies. It is on by default for Workspace. For personal Gmail, check **Gmail settings, See all settings, Forwarding and POP/IMAP, Enable IMAP**.

## 2. Add the address in Rev Hub

1. As an admin, open **Settings, Email sending**, and press **Add sending address**.
2. Enter the address, the name people will see (for example `Suraasa`), the app password, and the daily limit.
3. Press **Save and check**. Rev Hub signs in to send and to read mail. If Google refuses, the page says why in plain words.

## 3. Send

1. Make templates under **Email templates**. Fields like `{{first_name}}` fill in per contact. `{{school_name ?? "your school"}}` gives a fallback when the field is empty.
2. On **Contacts**, tick contacts (or **Select all matching**), then press **Send email**.
3. Pick a template and a sending address. The big number is how many emails will go out after removing duplicates, contacts with no email, and anyone who unsubscribed or bounced.
4. Optionally tick **Also use "Other emails"** to use a contact's extra address when their own is missing or already taken.
5. Preview, then confirm. Keep the page open to send fastest. If you close it, sending carries on at the daily background run.

## Limits and warming up

Gmail allows about 2,000 emails a day per Workspace address (500 for personal Gmail). A new address that suddenly sends thousands lands in spam, so start low:

| Week | Daily limit per address |
| --- | --- |
| 1 | 100 to 200 |
| 2 | 300 to 500 |
| 3 | 800 to 1,000 |
| After | up to 2,000 |

Rev Hub never sends more than the daily limit in any 24 hours and holds the rest for the next day.

## Replies, bounces and unsubscribes

- Replies are checked when someone opens a contact or the Sent emails page (at most every 2 minutes per address), when you press **Check for replies**, and in the daily background run. Rev Hub only reads emails that answer something it sent.
- A bounce marks the address as **bounced** and it is skipped from then on.
- Every email has an unsubscribe link and the one-click unsubscribe header that Gmail and Yahoo require for bulk senders. A reply that just says "unsubscribe" counts too.
- Admins can see and undo these on **Settings, Email sending, Do-not-email list**.

## Good practice

- Only email people who expect to hear from Suraasa, and keep the content relevant to their school.
- Keep spam complaints under 0.3% (Google's limit). Check <https://postmaster.google.com> once you send in volume.
- Do not paste the app password anywhere else. Removing it in Google stops Rev Hub sending at once.
