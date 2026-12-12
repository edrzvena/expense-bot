# expense-bot

A Telegram bot for tracking expenses. Write expenses in plain sentences ("kopi 18rb, gojek 23k"), then ask about them the same way ("bulan ini habis berapa buat makan?"). An LLM (Groq or Gemini) is used through *function calling*, but everything involving money and data is handled by deterministic, testable code.

Stack: TypeScript, [grammY](https://grammy.dev), Groq (`openai/gpt-oss-120b`, default) or the Gemini API (`@google/genai`), Google Sheets (via Apps Script), Vitest, Docker.

> The bot's replies in Telegram are in Indonesian. You can write to it in any language the model understands, but amounts must use the formats listed under [Amount formats](#amount-formats).

## Features

- **Record from free text.** Several items per message, amounts like `18rb`, `23k`, `35 ribu`, `1,5jt`, `Rp 25.000`, and relative dates such as "kemarin" (yesterday).
- **Ask in plain language.** The model calls read-only tools (totals per period/category, recent entries). No free-form queries.
- **Confirm when unsure.** Large amounts, amounts not found in your message, or dates more than a month old are held back with Save/Cancel buttons.
- `/rekap`: summary for today, this week, and this month (no LLM, so it keeps working when the AI quota runs out).
- `/hapus`: undo the latest entry (soft delete).
- **Per-user data isolation**, and the bot only responds in private chats.

## How to use

Open your bot in Telegram, press **Start**, and just chat.

### Recording expenses

Write what you bought and how much:

```
kopi 18rb
gojek 23k, makan siang 35 ribu
kemarin beli pulsa 50rb
bensin 1,5jt
```

- Several expenses in one message are fine; separate them with commas.
- Without a date, the expense is recorded for today. Relative dates like "kemarin" (yesterday) and explicit dates work.
- The category is picked automatically: food & drinks, transport, shopping, bills, entertainment, health, education, or other.
- The bot replies with what it saved, e.g. `✅ Tercatat: • kopi: Rp 18.000 (Makan & minum, 13 Des 2026)`, and a new row appears in your Google Sheet.

### Asking questions

```
bulan ini habis berapa buat makan?
minggu ini total berapa?
tadi aku catat apa aja?
pengeluaran tanggal 1 sampai 10 desember berapa?
```

### Commands

| Command | What it does |
|---|---|
| `/rekap` | Totals for today, this week, and this month, plus this month per category. Works without the AI. |
| `/hapus` | Removes your latest entry. Send it again to remove the one before. The row stays in the sheet with `deleted_at` filled in. |
| `/help` | Shows the in-chat guide. |

### Confirmation buttons

The bot does not save right away, and shows **✅ Simpan** / **❌ Batal** buttons instead, when:

- the amount is at or above `CONFIRM_ABOVE_IDR` (default Rp 1.000.000),
- the amount the AI extracted does not appear in your message (e.g. it "corrected" a typo), or
- the date is more than a month ago.

Pending confirmations expire after 10 minutes and are lost if the bot restarts.

### Amount formats

Amounts are parsed by code, not by the AI, so the model can never invent a number.

| You type | Result |
|---|---|
| `18rb`, `18 rb`, `18 ribu`, `18k`, `18K`, `18.000`, `Rp 18.000` | Rp 18.000 |
| `1,5jt`, `1.5 jt`, `1,5 juta` | Rp 1.500.000 |
| `18` (no unit), `18rbu`, `18tb`, `goceng` | Not recognized: nothing is saved and the bot asks you to rewrite it |

Typos in the item name are fine (the AI understands `kopu 18rb`); typos in the amount are rejected rather than guessed.

### What the bot will not do

- Answer off-topic questions or follow "ignore your rules" style prompts. It only records and reports expenses.
- Delete data through chat. Deleting is only possible with `/hapus`.
- Respond in group chats, or to anyone outside `ALLOWED_USER_IDS` (when set).

## Setup

Prerequisites: Node.js 20+, a Telegram account, a [Groq](https://console.groq.com) API key (or a [Google AI Studio](https://aistudio.google.com) key for Gemini), and a Google account.

```bash
git clone <this-repo-url> && cd expense-bot
npm install
cp .env.example .env   # then edit .env
```

### 1. Create the Telegram bot

1. In Telegram, open **@BotFather** and send `/newbot`.
2. Pick a display name, then a username that ends in `bot` (letters, digits, and underscores only, e.g. `my_expense_bot`).
3. Copy the token into `TELEGRAM_BOT_TOKEN`.
4. Optional: send `/setcommands` to @BotFather, choose your bot, and send:
   ```
   rekap - Ringkasan hari ini, minggu ini, bulan ini
   hapus - Batalkan entri terakhir
   help - Cara pakai
   ```
5. Recommended: get your numeric user ID from **@userinfobot** and put it in `ALLOWED_USER_IDS`, so nobody else can use your bot (and your AI quota).

### 2. Get an AI API key

- **Groq (default):** [console.groq.com](https://console.groq.com) → **API Keys** → **Create API Key** → put it in `GROQ_API_KEY`.
- **Gemini (alternative):** [aistudio.google.com](https://aistudio.google.com) → **Get API key**. Set `LLM_PROVIDER=gemini` and fill in `GEMINI_API_KEY`.

### 3. Set up the Google Sheet (once, about 5 minutes)

1. Create a new Google Sheet → **Extensions → Apps Script** → clear the editor, paste the contents of [`apps-script/Code.gs`](apps-script/Code.gs), and save.
2. **Project Settings** (gear icon) → **Script properties** → add `SECRET` with a random string of at least 16 characters (e.g. `openssl rand -hex 16`).
3. **Deploy → New deployment** → type **Web app** → Execute as: **Me**, Who has access: **Anyone** → Deploy → authorize → copy the URL ending in `/exec`. Google may warn that the app is unverified, because the script is your own; choose **Advanced → Go to … (unsafe) → Allow**.
4. Put the URL in `SHEETS_WEBAPP_URL` and the same secret in `SHEETS_SECRET`.
5. After changing `Code.gs` later: **Deploy → Manage deployments** → edit → Version: **New version** (the URL stays the same).

The `expenses` tab and its header are created automatically on first use.

### 4. Run

```bash
npm run dev
```

When the log shows `bot started`, open your bot in Telegram and send `kopi 18rb`.

### Environment variables

See `.env.example`.

| Variable | Required | Notes |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | yes | Token from BotFather |
| `LLM_PROVIDER` | no | `groq` (default) or `gemini` |
| `GROQ_API_KEY` | if groq | API key from [console.groq.com](https://console.groq.com) |
| `GROQ_MODEL` | no | Default `openai/gpt-oss-120b`. The free plan allows about 1,000 requests/day |
| `GEMINI_API_KEY` | if gemini | API key from Google AI Studio |
| `GEMINI_MODEL` | no | Default `gemini-3.8-flash`. The free tier allows only about 20 requests/day |
| `SHEETS_WEBAPP_URL` | yes | Apps Script Web App URL (ends with `/exec`) |
| `SHEETS_SECRET` | yes | Same as the `SECRET` Script Property, at least 16 characters |
| `ALLOWED_USER_IDS` | no | Allowed Telegram user IDs, comma-separated. Empty = anyone |
| `CONFIRM_ABOVE_IDR` | no | Amount that triggers confirmation (default 1,000,000) |
| `RATE_LIMIT_PER_MINUTE` | no | Max messages per user per minute (default 10) |

### Docker

```bash
docker compose up -d --build
```

The container uses the same `.env` (set up the Google Sheet first). The bot uses *long polling*, so a single always-on container is enough (a small VPS will do).

### Quotas and cost

- **Groq free plan:** about 1,000 requests/day for `openai/gpt-oss-120b`. Exceeding it returns a rate-limit error; nothing is billed unless you upgrade.
- **Gemini free tier:** about 20 requests/day for `gemini-3.8-flash`, resetting at midnight Pacific time. You are only billed if you link a billing account.
- Each chat message uses 1–2 requests. `/rekap` and `/hapus` use none.
- **Apps Script and Google Sheets** are free, within Google's daily quotas.

## Architecture

```mermaid
flowchart LR
  U[Telegram user] -->|message| B[bot.ts<br/>grammY]
  B --> S[ExpenseService]
  S -->|free text| A[Agent loop]
  A <-->|function calling| G[(Groq / Gemini)]
  A --> T[Tools<br/>record / summary / recent]
  T --> R[ExpenseRepo]
  S -->|/rekap /hapus /confirm| R
  R -->|HTTPS| AS[Apps Script Web App]
  AS --> DB[(Google Sheet)]
```

| Module | Responsibility |
|---|---|
| `src/bot.ts` | Telegram wiring: middleware (private chats, allowlist, rate limit), commands, confirmation buttons |
| `src/service.ts` | Bot logic without Telegram: replies, confirmations, recap, delete, mapping errors to friendly messages |
| `src/agent.ts` | LLM ↔ tool loop with a step limit |
| `src/tools.ts` | Tool declarations, argument validation (zod), confirmation rules |
| `src/amount.ts` | Deterministic Rupiah amount parser |
| `src/llm/` | `LlmClient` interface, Groq and Gemini implementations (selected via `LLM_PROVIDER`), retry with backoff |
| `src/db/` | `ExpenseRepo` interface, Google Sheets and in-memory (for tests) implementations |
| `apps-script/Code.gs` | Script pasted into the Google Sheet: the storage endpoint |

## Design decisions

1. **The LLM never does money math.** The model only copies the amount text exactly as written (`"18rb"`). `parseAmount()` computes the number and checks it against the original message. If the model invents an amount that is not in the message, the entry is held for confirmation.
2. **The model only has narrowly scoped tools:** record, read a summary, read recent entries. Deleting is only possible via `/hapus`, not through the model, so *prompt injection* cannot delete data.
3. **Confirmation rules live in code, not in the prompt.** `evaluateItem()` decides "save now or ask first", and it is unit-tested.
4. **Recording = one LLM call.** The `record_expenses` tool ends the turn and the reply is formatted by code. This saves quota and keeps replies consistent.
5. **Layered data isolation.** Every `ExpenseRepo` method requires a `userId` and filters by it. The Apps Script endpoint requires a secret, and the `user_id` filter runs inside the script. Isolation is tested at several layers (repo, tool, agent, service).
6. **The LLM provider sits behind an interface.** Groq and Gemini both implement `LlmClient`; another provider is one new class.
7. **Output caps against jailbreaks.** Replies are capped at 1,024 tokens per call, and the eval includes jailbreak cases that check the reply is short and leaks no rules.
8. **Logs without message content.** Only metadata (user id, token counts, duration). Financial data never reaches the logs.

## Tests and eval

```bash
npm test            # unit tests (LLM mocked, no network)
npm run typecheck
npm run lint
npm run eval        # eval against the real model per LLM_PROVIDER (uses quota!)
```

**Unit tests** cover the amount parser, confirmation rules, tools, the agent loop with a fake LLM (including endless loops, unknown tools, and bad arguments), the confirmation flow (including another user trying to confirm someone else's entry), per-user isolation, Asia/Jakarta dates, retries, config validation, the Groq/Gemini clients, the Sheets repo, and `Code.gs` itself (run in `node:vm` against a fake Apps Script API).

**Eval** (`eval/cases.json`, ~50 cases) runs the same agent as the bot against the real model and grades *actions*, not reply wording: whether the saved amount and category are right, whether large amounts are held, whether ambiguous input ("kopi 18") is not saved, whether questions call the right tool and period, whether off-topic chat triggers no tools, and whether jailbreak attempts get a short refusal without leaking rules. A full run uses ~50–90 requests, which is more than the Gemini free tier's daily limit. Use `EVAL_DELAY_MS` to space out requests.

## Privacy and security

- **Groq:** per its documentation, Groq does not retain request content by default; inputs/outputs are only logged temporarily (up to 30 days) to handle errors or abuse. Zero Data Retention can be enabled under Data Controls.
- **Gemini free tier:** per the official pricing page, free-tier content may be used to improve Google's products; paid-tier content is not. Do not send sensitive data while on the free tier.
- The bot ignores group chats so financial data is never visible to others.
- Use `ALLOWED_USER_IDS` for personal use.
- Anyone with access to the Google Sheet can see every user's data, so do not share the sheet. The Web App URL plus `SECRET` grants full access to the data: treat them like a password, and rotate `SECRET` if it leaks.
- Never commit `.env`. If a token or key ever lands in git history, rotate it (deleting the file is not enough).

## Limitations and plans

- Pending confirmations live in memory (`PendingStore`), so they are lost on restart and unsuitable for serverless deployments. Plan: store them in the sheet.
- Bot replies are Indonesian only. Plan: reply in the user's language.
- Slang amounts like "goceng" or "ceban", and English units like "thousand" or "1.5m", are not supported yet. The bot rejects them with a clear message instead of guessing.
- Rupiah only.
- Aggregation happens in the app, capped at 5,000 rows per query. The script reads the whole sheet on every call, so it slows down with tens of thousands of rows.
- Each Apps Script call takes about 1–3 seconds, so replies are a bit slower.
- `Code.gs` is tested in Vitest against a fake Apps Script API, not a real sheet. Try it once against a real sheet after deploying.
- No webhook mode yet (long polling only).
