# WhatsApp messages to contacts

Rev Hub can send one WhatsApp template to many contacts and log every message, and every reply, on the contact's timeline under **WhatsApp**. It works like bulk email (docs/email-sending.md): select contacts, pick a template and a number, check the counts, send.

There are two kinds of WhatsApp number:

| | Your own phone | WhatsApp Business number |
| --- | --- | --- |
| Who presses Send | You, in WhatsApp, one message at a time | Rev Hub |
| Daily limit | 30 by default, never more than 50 | Set by Meta: starts at 250 people a day |
| Replies on the timeline | You log them by hand | Automatically |
| Cost | Free | About ₹0.86 per marketing message plus GST |
| Status | Ready now | Coming next, once a Business number is set up |

## Why your own phone is limited

WhatsApp's rules forbid bulk or automated messages from a normal WhatsApp account, and it bans numbers that message many people who don't know them, often for good. So Rev Hub never sends from a personal number. It opens WhatsApp with the message already typed, and you read it and press Send yourself. It never sends in the background, never sends without you, and stops at the phone's daily limit. The warning is shown on the send screen every time.

## 1. Add your phone

**WhatsApp numbers**, then **Add my phone**. Give it a name ("Shrayansh's phone"), the WhatsApp number, and how many chats a day (start at 20 to 30). Anyone who can send emails can add their own phone. Only they, or an admin, can change or remove it.

## 2. Write a template

**WhatsApp templates**, then **New template**. The fields such as `{{first_name}}` and `{{school_name}}` work as they do in email templates. `{{first_name ?? "Sir/Madam"}}` writes "Sir/Madam" when the first name is empty. WhatsApp shows `*stars*` as bold and `_underscores_` as italics. A message can be up to 4,096 characters, but short ones get more replies.

## 3. Send

1. In **Contacts**, select people (or filter, then select all matching) and press **Send WhatsApp**. On a contact's page, press **WhatsApp**.
2. Pick the template and the number. The page shows exactly how many messages will go out:
   - **One per mobile number.** Contacts who share a school office mobile get one message between them.
   - **Mobiles only.** Numbers are cleaned into the +91 format first (`098…`, `+91 98…`, `0091…` all work). Indian numbers that don't start with 6, 7, 8 or 9 are landlines, and are left out.
   - **Nobody who said no**, and no number marked "Not on WhatsApp".
   - **Download the list of contacts left out** gives a spreadsheet of who was left out and why, so the numbers can be fixed.
3. Press **Start sending**. For each contact Rev Hub shows the name, school, number and message:
   - **Open in WhatsApp** opens WhatsApp (the app, or WhatsApp Web) with the message typed in. Check it and press Send there.
   - **I sent it** logs it on the contact's timeline and moves on.
   - **Skip**, **Not on WhatsApp** or **They said no**. The last two put the number on the **Never message these numbers** list, and "They said no" also sets the contact's WhatsApp consent to Opted out.
4. You can close the page and carry on later from **WhatsApp sends**. Only the person who started a send can carry on with it.

## 4. Replies

Replies arrive on your phone. On the contact's page, choose **Log activity, WhatsApp, They sent me**, paste the reply and save. It shows on the timeline, and the send counts it as replied.

## Data and backups

New tables: `whatsapp_senders`, `whatsapp_batches`, `whatsapp_batch_items` and `whatsapp_suppressions` (migration 0007). WhatsApp templates are in `email_templates` with `channel = 'whatsapp'`. Every message is also a row in `whatsapp_messages` (from the first migration) and an activity of type `whatsapp`. The nightly Google Sheet backup picks up the new tables by itself. The Business number access token (`whatsapp_senders.secret_sealed`) is left out of backups, like the Gmail app passwords.
