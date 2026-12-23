
# 🦉 Noctua Mail

<img src="public/icons/icon-192.png" alt="Noctua logo" width="120" style="float: right;"/>

A fast web-based mail client (IMAP/SMTP) built with Bun, TypeScript, and Next.js.

I am trying to combine the advantages of GMail, Thunderbird and Spark, step by step, keeping full IMAP compatibility using IMAP (custom) properties and relying on standard email headers for all features.

A working WebCal integration is planned, I need it, and it will be the first thing I will be working on after the mail client is stable and usable for daily use.

![noctua-mail.png](doc/noctua-mail.png)

## ✨ Key Features

### 🧠 Adaptive Email Categorization
Automatic message categorization into **Newsletter**, **Notification**, and **Transactional** using a hybrid approach:
- **Heuristic classifier** based on robust mail headers and content signals
- **Per-account online learning** from manual category actions (set/change/clear)
- **Manual override controls** directly in the message action menu
- **Debug visibility** for learned model state and feedback events in Account Settings → Categorization

See `doc/CATEGORIZATION.md` for technical details.

### 🏷️ Topics
Local topic tagging for threads with lightweight learning from your past assignments:
- **Manual topic assignment** from the message menu for projects, interests, or workflows
- **Learned suggestions** based on sender, recipient, and mailing-list signals from previously tagged threads

### 🔗 Related Mails
Discover connections across your inbox with related mails. When viewing any email, instantly find related messages based on:
- **Subject similarity** – Find conversations on similar topics
- **Sender/Recipient overlap** – Track communications with the same people
- **Thread references** – Follow email chains using In-Reply-To and References headers
- **Calendar invite UID matches** – Find invitation updates/cancellations tied to the same event

Access via the "Show related" option in the message action menu or search with `related:<mail-id>`. For calendar invites, use `invite:<uid>` (or `event:<uid>`) to find related invitation mails.

### 💡 Mail Assistant
Ask an AI about your mail inside the app, for example what was important in the last days, what could be spam, or what could be filed elsewhere:
- **Your own AI account** – Each user sets up a provider, API key and model under Account settings → Assistant: Claude, OpenAI, Google Gemini, or any OpenAI-compatible server
- **All mailboxes** – Questions cover every account of the user. Single accounts can be excluded for good or left out of one conversation
- **Changes on approval** – Ask it to sort or clean up, and it shows a card with the changes: move mails to existing folders, add or remove topics, mark as read, flag or to-do. Untick what you don't want and click Apply; Undo takes the changes back. Nothing changes without that click, and it cannot send mail or delete it for good
- **Answers link to the mails** they are based on, and never load external images or link to web pages

The mails needed to answer a question are sent to the chosen provider.

### 🤖 MCP Integration
Built-in **Model Context Protocol (MCP)** support lets AI clients work with your mailbox through a structured, documented tool interface:
- **Search and retrieval tools** – Query messages, folders, topics, and mailing list aliases
- **AI-friendly schemas** – Discover tool inputs and outputs through MCP `tools/list`
- **Actionable workflows** – Create drafts and use mailbox data from external AI assistants without scraping the UI
- **Calendar tools** – List and read events (recurring ones expanded per occurrence), create events, edit events that were created manually or over MCP, and schedule or remove reminders. Events from email invites stay read-only, and no tool answers an invitation or sends mail

### 🧵 Thread View Across Folders
Unified conversation threading that works **across all folders**. Whether emails are in Inbox, Sent, or any other folder, Noctua Mail intelligently groups them into cohesive threads. Collapse and expand conversations with ease, maintaining context no matter where messages are stored.

### 🎯 Workflow Views
Built-in virtual folders keep triage fast and actionable:
- **Focused** – Prioritized inbox view for what matters now
- **Action Queue** – Messages that are flagged, marked TODO, or marked done
- **Invite Deck** – Calendar invitation-focused view with unread/total counters

### ⏰ Calendar Invite Reminders
Schedule reminders directly from ICS invites and get desktop/system notifications at the right time:
- **Per-invite reminder controls** – Schedule, modify, and delete reminders from the invite preview
- **Recurring invite support** – Reminder timing follows recurring event rules (`RRULE` + exceptions)
- **Automatic invite update handling** – Reminder records are updated/removed when invite updates or cancellations arrive
- **Offline-aware delivery** – PWA/service worker delivery with local cache and due-lookback handling

### 📅 Calendar Feed (WebCal)
Subscribe to an account's calendar from Apple Calendar, Google Calendar, Thunderbird or any other app that reads iCalendar feeds:
- **Read-only ICS feed** – All events of the account, including recurring series and all-day events
- **Secret links** – Create one link per app or device in Account Settings → Calendar; each is offered as a `webcal://` link and as a plain URL
- **Revocable** – Deleting a link stops the feed for that app; only a hash of the link's token is stored, so a link is shown once

Anyone who has a link can read the calendar, so treat it like a password.

### ✍️ Markdown Composing
Write emails in **Markdown** with a dedicated compose mode and send them as fully rendered HTML (with plain-text fallback), while preserving clean markdown source in drafts.

### 🔐 IMAP-Only Authentication
Simple, secure authentication using your existing IMAP credentials. No separate user accounts and no stored passwords to manage – just connect with your email server credentials and start using Noctua Mail immediately.

---

## 🚀 Features

### 📧 Email Management
- **IMAP sync** – Full folder and message synchronization
- **SMTP support** – Send and reply to emails
- **Multiple accounts** – Manage several email accounts
- **Rich message viewing** – HTML, Text, Markdown, and Source views
- **Attachments** – Inline display and downloadable files
- **Calendar invites** – Display ICS details (full calendar support in progress 📅)
- **Calendar reminders** – Schedule notifications for invite events, including recurring meetings
- **Automatic invite updates** – Apply invite changes/cancellations to existing reminder data

### 🎨 UI
- **Three-pane layout** – Folders, message list, and message view
- **Dark mode** 🌙 – Easy on the eyes
- **Installable PWA** 📱 – Install as a native app on desktop
- **OS notifications** 🔔 – Get notified of new emails
- **Responsive design** – Resizable panes with independent scrolling
- **Per-message text scaling** – Adjust font size (or zoom for HTML) for individual messages
- **Virtualized lists** ⚡ – Blazing-fast display of thousands of emails
- **Workflow folders** – Focused, Action Queue, and Invite Deck virtual views

### 🔍 Powerful Search
- **Full-text search** powered by SQLite FTS5
- **Field filtering** – Search by `from:` (even `from:me`), `to:`, `subject:`, and more
- **Related mail search** – Find connected conversations with `related:<mail-id>`
- **Invitation mail search** – Find invite-related mails via `invite:<uid>` (or `event:<uid>`)
- **Search across all folders** – Or narrow down to specific folders

### 💬 Smart Threading
- **Intelligent conversation grouping** – Automatically thread related messages
- **Cross-folder threading** – See complete conversations regardless of folder location
- **Collapse/expand threads** – Focus on what matters
- **Visual thread indicators** – Clear hierarchy and relationships

---

## 🛠️ Tech Stack

- **Runtime** – [Bun](https://bun.sh)
- **Framework** – [Next.js](https://nextjs.org) (App Router)
- **Language** – TypeScript
- **UI** – [Radix UI](https://www.radix-ui.com/themes) + [Lucide Icons](https://lucide.dev)
- **Email** – [ImapFlow](https://imapflow.com) + [Nodemailer](https://nodemailer.com)
- **Database** – SQLite (bun:sqlite) with FTS5 full-text search
- **Rich Text** – [Lexical](https://lexical.dev)

---

## 🏃 Getting Started

### Prerequisites
- [Bun](https://bun.sh) runtime installed

### Installation

```bash
bun install
bun run dev
```

Open [http://localhost:3654](http://localhost:3654) in your browser.

### Desktop app

Noctua Mail can also be packaged as a native desktop app using Tauri. See [`doc/DESKTOP.md`](doc/DESKTOP.md) for setup, development, and packaging instructions.

### Testing

Run all tests:

```bash
bun test
```

Run only the message list behavior regression tests:

```bash
bun test app/components/mailclient/messagelist/listBehavior.test.ts
```

---

## ⚙️ Configuration

### Data Storage
Local data is stored in `.data/` directory:
- SQLite database
- Message sources
- Attachments (stored separately for performance)

### Environment Variables

#### IMAP Credentials Storage
Configure how IMAP/SMTP credentials are stored:

```bash
IMAP_CREDENTIALS_STORAGE=both  # Options: cookie | db | both (default: both)
```

- **`cookie`** – Credentials only in sealed session cookie
- **`db`** – Credentials only in encrypted database
- **`both`** – Credentials in both cookie and encrypted database (recommended)

New-mail notifications for accounts other than the one on screen need `db` or `both`: the
server checks those mailboxes with the stored credentials. With `cookie` they only work
for accounts signed in since the server last started.

```bash
IMAP_SECRET_KEY=<32-byte-hex-key>  # Required for DB encryption
```

#### Authentication
Control access to the application:

```bash
SESSION_SEAL_KEY=<32-byte-hex-key>  # Required for session cookie sealing
```

#### Mail Assistant
API keys of the mail assistant are stored encrypted in the database, one per user. This
needs `IMAP_CREDENTIALS_STORAGE` set to `db` or `both`; with `cookie` the assistant can't
be set up.

The server only connects to assistant servers on public addresses, so that users can't
reach services in its internal network. To allow a model server on the same machine or
network:

```bash
ASSISTANT_ALLOW_PRIVATE_URLS=true  # Default: off. The desktop app always allows it
```

#### Reverse Proxy / Rate Limiting

The rate limiter (applied to `/api/auth/login`, `/api/auth/signup`, `/api/probe`) keys
requests by client IP. Since `Request` doesn't expose the TCP peer, it relies on
`X-Forwarded-For`, which means the reverse proxy in front of Noctua **must sanitise
that header** so a client can't spoof their own rate-limit identity.

Noctua assumes one trusted reverse proxy in front by default (no env var needed).
The recommended Caddy configuration uses the global `trusted_proxies` directive,
which instructs Caddy to ignore any `X-Forwarded-For` the client tries to send
and insert the real remote IP instead:

```caddy
{
    servers {
        trusted_proxies static private_ranges
    }
}

yourdomain.tld {
    reverse_proxy localhost:3654
}
```

If you need a different topology, use `TRUSTED_PROXY_HOPS` to override the default.
The value is the number of reverse-proxy hops whose `X-Forwarded-For` entry Noctua
should trust:

```bash
TRUSTED_PROXY_HOPS=1   # Default — single reverse proxy in front (no need to set this)
TRUSTED_PROXY_HOPS=2   # Two chained trusted proxies (e.g. Cloudflare → Caddy → Noctua)
TRUSTED_PROXY_HOPS=0   # Noctua directly on a public interface; ignore XFF entirely
```

- **`1` (default)** — rightmost `X-Forwarded-For` entry (the IP the proxy saw) is used.
- **`N ≥ 2`** — the entry at `XFF[length - N]` is used. Requires at least `N`
  entries in `XFF`; if fewer are present (topology mismatch), the request falls
  back to the `"unknown"` global bucket rather than trusting a potentially
  client-supplied leftmost entry.
- **`0` / `false`** — forwarded headers are ignored; rate limiting becomes a single
  global bucket per limiter. Coarse, but safe when Noctua is exposed directly.

### Data Directory
Customize the data directory location:

```bash
NOCTUA_DATA_DIR=../noctua-data  # Default: .data/
```

---

## ℹ️ Current Limitations

- **Desktop-optimized** – Installable as a PWA, the UI is currently optimized and targeted for desktop use. Mails for mobile devices are better managed in a real app instead of a browser based webmail client. Mobile support will be improved over time, but it is not the primary focus.

---

## 📄 License

This project is licensed under the [Elastic License 2.0](LICENSE).

**You are free to:**
- ✅ Use, modify, and distribute this software
- ✅ Host it yourself for personal or commercial use

**You may not:**
- ❌ Provide the software to third parties as a managed cloud service (SaaS)

---

## 🤝 Contributing

Contributions are welcome! Feel free to open issues or submit pull requests.

The code is primarily written by AI agents (Claude, Codex, GitHub Copilot, Antigravity).

---

Built with ❤️ and 🤖 by [Paul Wellner Bou](https://paul.wellnerbou.de)
